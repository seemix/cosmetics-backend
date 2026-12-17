import axios from 'axios'
import { commitTransaction, createLocalReq, getPayload, initTransaction, killTransaction, type Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { acceptPayment, acceptPaymentState } from '@/collections/Orders/endpoints/acceptPayment'
import { checkCashCache } from '@/endpoints/cashCacheCheck'
import { up as migratePrepayments } from '@/migrations/20261209_200000_allocate_customer_prepayments'
import config from '@/payload.config'
import type { CashOperation, Order } from '@/payload-types'
import { applyCashMoves } from '@/services/finance/cashLedger.service'
import { getOrderRevenueBani } from '@/services/finance/orderPayments.service'

import { TestData } from './helpers/fixtures'
import { shipOnCredit } from './helpers/ship'
import { silenceSideEffects } from './helpers/orderCall'
import {
  cleanupStock,
  createAdmin,
  deleteDocumentsDirectly,
  inTransaction,
  stockUp,
  type AuthUser,
} from './helpers/stock'

let payload: Payload
let data: TestData
let admin: AuthUser
let customer: string
let brand: string
let warehouse: string
let rent: string
let delivery: string
let previousSettings: Record<string, unknown>

const tag = `CPAY-${Date.now()}`
const products: string[] = []
const warehouses: string[] = []
const orders: string[] = []
const accounts: string[] = []
const operations: Array<number | string> = []
const customers: string[] = []
const fundingDoc = { collection: 'test-docs', id: 'customer-payments-funding' }
const telegramEnv = { token: process.env.TELEGRAM_BOT_TOKEN, chat: process.env.TELEGRAM_CHAT_ID }

const idOf = (value: unknown) => String(typeof value === 'object' && value ? (value as { id: unknown }).id : value)

const settings = (patch: Record<string, unknown>) =>
  payload.updateGlobal({ slug: 'accounting-settings', data: patch as never })

const asAdmin = {
  get user() {
    return admin
  },
  overrideAccess: false,
} as const

const newAccount = async (suffix: string) => {
  const doc = await payload.create({
    collection: 'cash-accounts',
    data: { name: `${tag} ${suffix}`, code: `${tag}-${suffix}`, kind: 'cash' },
  })
  accounts.push(String(doc.id))
  return String(doc.id)
}

const fund = (account: string, amountBani: number) =>
  inTransaction(payload, (req) => applyCashMoves(req, { doc: fundingDoc, lines: [{ account, deltaBani: amountBani }] }))

const balanceOf = async (id: string) =>
  (await payload.findByID({ collection: 'cash-accounts', id, depth: 0 })).balanceBani

const movesOf = async (id: number | string) =>
  (
    await payload.find({
      collection: 'cash-moves',
      where: { docCollection: { equals: 'cash-operations' }, docId: { equals: String(id) } },
      sort: 'createdAt',
      pagination: false,
      depth: 0,
    })
  ).docs

const newCustomer = async () => {
  const id = String((await data.user()).id)
  customers.push(id)
  return id
}

/**
 * Замовлення з адмінки на 1 шт. за 100,00: відвантажене (в кредит, В24) й проведене, якщо облік увімкнено;
 * `pending` чекає відвантаження (В20). Кожне має свого клієнта, бо гроші клієнта гасять усі його борги
 * (розд. 6.4); гостьове без клієнта й лишається `pending`: неоплачений гість не відвантажується (В24).
 */
const newOrder = async (options: { guest?: boolean; pending?: boolean } = {}): Promise<Order> => {
  const product = String((await data.product({ brand, retailPrice: 100 })).id)
  products.push(product)
  await stockUp(payload, product, warehouse, 5, 5000)

  const order = await payload.create({
    collection: 'orders',
    user: admin,
    data: {
      items: [{ product, quantity: 1, price: 0 }],
      total: 0,
      status: options.pending || options.guest ? 'pending' : 'shipped',
      ...(options.guest ? {} : { customer: await newCustomer() }),
    } as never,
    depth: 0,
    context: shipOnCredit,
  })
  orders.push(String(order.id))
  return order
}

const advanceOf = async (order: Order) => {
  const { docs } = await payload.find({
    collection: 'customer-balances',
    where: { customer: { equals: idOf(order.customer) } },
    depth: 0,
  })
  return docs[0]?.balanceBani ?? 0
}

const orderOf = (order: Order) => payload.findByID({ collection: 'orders', id: order.id, depth: 0 })

const paymentOf = async (order: Order) => {
  const doc = await orderOf(order)
  return { paidBani: doc.paidBani, paymentState: doc.paymentState, status: doc.status }
}

const setStatus = (order: Order, status: Order['status']) =>
  payload.update({ collection: 'orders', id: order.id, user: admin, data: { status }, depth: 0, context: shipOnCredit })

type PaymentType = Extract<CashOperation['type'], 'customer_receipt' | 'customer_refund'>

const draft = async (type: PaymentType, order: Order, account: string, amountBani: number) => {
  const doc = await payload.create({
    collection: 'cash-operations',
    data: { status: 'draft', operationDate: '2026-10-25T00:00:00.000Z', type, account, amountBani, order: order.id },
    ...asAdmin,
  })
  operations.push(doc.id)
  return doc
}

const post = (id: number | string) =>
  payload.update({ collection: 'cash-operations', id, data: { status: 'posted' }, ...asAdmin })

const reverse = (id: number | string) =>
  payload.update({
    collection: 'cash-operations',
    id,
    data: { status: 'reversed', reversalReason: 'entered by mistake' },
    ...asAdmin,
  })

/** Створення й проведення операції оплати. */
const pay = async (type: PaymentType, order: Order, account: string, amountBani: number) => {
  const doc = await draft(type, order, account, amountBani)
  return post(doc.id)
}

const statusOf = async (id: number | string) => (await payload.findByID({ collection: 'cash-operations', id })).status

describe('C3: надходження й повернення від покупця', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    data = new TestData(payload)
    silenceSideEffects(payload)
    admin = await createAdmin(payload, data)
    customer = String((await data.user()).id)
    brand = String((await data.brand()).id)

    const doc = await payload.create({ collection: 'warehouses', data: { name: `${tag} shop`, code: `${tag}-shop` } })
    warehouse = String(doc.id)
    warehouses.push(warehouse)

    const category = await payload.create({
      collection: 'expense-categories',
      data: { name: `${tag} rent`, code: `${tag}-rent` },
    })
    rent = String(category.id)
    delivery = String(
      (await payload.create({ collection: 'expense-categories', data: { name: `${tag} delivery`, code: `${tag}-delivery` } })).id,
    )

    const before = await payload.findGlobal({ slug: 'accounting-settings', depth: 0 })
    previousSettings = {
      stockControlEnabled: before.stockControlEnabled ?? false,
      defaultAdminWarehouse: before.defaultAdminWarehouse ? idOf(before.defaultAdminWarehouse) : null,
      lockedUntil: before.lockedUntil ?? null,
      deliveryFeeCategory: before.deliveryFeeCategory ? idOf(before.deliveryFeeCategory) : null,
    }
    await settings({ stockControlEnabled: true, defaultAdminWarehouse: warehouse, lockedUntil: null })
  })

  afterAll(async () => {
    process.env.TELEGRAM_BOT_TOKEN = telegramEnv.token
    process.env.TELEGRAM_CHAT_ID = telegramEnv.chat
    await settings({ stockControlEnabled: previousSettings.stockControlEnabled === true })
    await settings(previousSettings).catch(() => {})
    await deleteDocumentsDirectly(payload, 'cash-operations', operations)
    await payload.delete({ collection: 'cash-moves', where: { account: { in: accounts } } })
    await payload.delete({ collection: 'cash-accounts', where: { id: { in: accounts } } })
    await payload.delete({ collection: 'expense-categories', where: { id: { in: [rent, delivery] } } })
    await payload.delete({ collection: 'customer-moves', where: { order: { in: orders } } })
    await payload.delete({ collection: 'customer-moves', where: { customer: { in: customers } } })
    await payload.delete({ collection: 'customer-balances', where: { customer: { in: customers } } })
    await deleteDocumentsDirectly(payload, 'orders', orders)
    await cleanupStock(payload, products, warehouses)
    await data.cleanup()
    vi.restoreAllMocks()
  })

  describe('customer_receipt', () => {
    it('оновлює cash-moves, баланс каси, paidBani і paymentState; status замовлення не змінюється', async () => {
      const account = await newAccount('receipt')
      const order = await newOrder()
      expect(getOrderRevenueBani(order)).toBe(10000)
      expect(await paymentOf(order)).toEqual({ paidBani: 0, paymentState: 'unpaid', status: 'shipped' })

      const first = await pay('customer_receipt', order, account, 4000)

      expect(idOf(first.customer)).toBe(idOf(order.customer))
      expect(await balanceOf(account)).toBe(4000)
      expect((await movesOf(first.id)).map((move) => [String(move.account), move.deltaBani])).toEqual([[account, 4000]])
      expect(await paymentOf(order)).toEqual({ paidBani: 4000, paymentState: 'partial', status: 'shipped' })

      await pay('customer_receipt', order, account, 6000)

      expect(await balanceOf(account)).toBe(10000)
      expect(await paymentOf(order)).toEqual({ paidBani: 10000, paymentState: 'paid', status: 'shipped' })
    })

    it('переплата клієнта йде в аванс', async () => {
      const account = await newAccount('overpay')
      const order = await newOrder()
      await pay('customer_receipt', order, account, 9000)

      await pay('customer_receipt', order, account, 1001)

      expect(await balanceOf(account)).toBe(10001)
      expect(await paymentOf(order)).toMatchObject({ paidBani: 10000, paymentState: 'paid' })
      expect(await advanceOf(order)).toBe(1)
    })

    it('переплата гостьового замовлення відхиляється, документ лишається чернеткою', async () => {
      const account = await newAccount('overpay-guest')
      const order = await newOrder({ guest: true })
      await pay('customer_receipt', order, account, 9000)

      const doc = await draft('customer_receipt', order, account, 1001)
      await expect(post(doc.id)).rejects.toThrow(/Overpayment.*left to pay 10\.00/)

      expect(await statusOf(doc.id)).toBe('draft')
      expect(await balanceOf(account)).toBe(9000)
      expect(await movesOf(doc.id)).toHaveLength(0)
      expect(await paymentOf(order)).toMatchObject({ paidBani: 9000, paymentState: 'partial' })
    })

    it('дві паралельні надходження понад суму замовлення: гроші не губляться й не дублюються', async () => {
      const account = await newAccount('race')
      const order = await newOrder()
      const [a, b] = [
        await draft('customer_receipt', order, account, 6000),
        await draft('customer_receipt', order, account, 6000),
      ]

      const results = await Promise.allSettled([post(a.id), post(b.id)])
      const received = 6000 * results.filter((result) => result.status === 'fulfilled').length

      // Конфлікт запису може відхилити одне з проведень; що пройшло, те й розподілено.
      expect(received).toBeGreaterThan(0)
      expect(await balanceOf(account)).toBe(received)
      expect((await paymentOf(order)).paidBani).toBe(Math.min(received, 10000))
      expect(await advanceOf(order)).toBe(received - Math.min(received, 10000))
    })

    it('скасоване замовлення не приймає оплату', async () => {
      const account = await newAccount('cancelled')
      const order = await newOrder()
      await setStatus(order, 'cancelled')

      const doc = await draft('customer_receipt', order, account, 100)
      await expect(post(doc.id)).rejects.toThrow(/is cancelled/)

      expect(await balanceOf(account)).toBe(0)
      expect(await paymentOf(order)).toMatchObject({ paidBani: 0, paymentState: 'unpaid' })
    })

    it('історичне замовлення (створене з вимкненим обліком) не приймає оплату', async () => {
      const account = await newAccount('not-posted')
      await settings({ stockControlEnabled: false })
      const order = await newOrder().finally(() => settings({ stockControlEnabled: true }))
      expect(order.accounting?.stockPostedAt ?? null).toBeNull()

      const doc = await draft('customer_receipt', order, account, 100)
      await expect(post(doc.id)).rejects.toThrow(/has not deducted stock/)

      expect(await balanceOf(account)).toBe(0)
      expect((await paymentOf(order)).paidBani).toBe(0)
    })

    it('клієнт або замовлення обов\'язкові, поля інших типів очищаються', async () => {
      const account = await newAccount('no-order')

      await expect(
        payload.create({
          collection: 'cash-operations',
          data: { status: 'draft', operationDate: '2026-10-25T00:00:00.000Z', type: 'customer_receipt', account, amountBani: 100 },
          ...asAdmin,
        }),
      ).rejects.toThrow(/Select the customer or the order/)

      const order = await newOrder()
      const expense = await payload.create({
        collection: 'cash-operations',
        data: {
          status: 'draft',
          operationDate: '2026-10-25T00:00:00.000Z',
          type: 'expense',
          account,
          amountBani: 100,
          category: rent,
          order: order.id,
          customer,
        },
        ...asAdmin,
      })
      operations.push(expense.id)

      expect(expense.order ?? null).toBeNull()
      expect(expense.customer ?? null).toBeNull()
    })

    it('гостьове замовлення приймає оплату, customer порожній', async () => {
      const account = await newAccount('guest')
      const order = await newOrder({ guest: true })

      const doc = await pay('customer_receipt', order, account, 10000)

      expect(doc.customer ?? null).toBeNull()
      expect(await paymentOf(order)).toMatchObject({ paidBani: 10000, paymentState: 'paid' })
    })
  })

  describe('customer_refund', () => {
    it('більше за paidBani відхиляється; після повернення paidBani і paymentState правильні', async () => {
      const account = await newAccount('refund')
      const order = await newOrder()
      await pay('customer_receipt', order, account, 10000)

      const tooMuch = await draft('customer_refund', order, account, 10001)
      await expect(post(tooMuch.id)).rejects.toThrow(/only 100\.00 paid/)

      const refund = await pay('customer_refund', order, account, 3000)
      expect((await movesOf(refund.id)).map((move) => move.deltaBani)).toEqual([-3000])
      expect(await balanceOf(account)).toBe(7000)
      expect(await paymentOf(order)).toEqual({ paidBani: 7000, paymentState: 'partial', status: 'shipped' })

      await pay('customer_refund', order, account, 7000)
      expect(await paymentOf(order)).toEqual({ paidBani: 0, paymentState: 'unpaid', status: 'shipped' })
      expect(await balanceOf(account)).toBe(0)
    })

    it('повернення на скасованому замовленні дозволене', async () => {
      const account = await newAccount('refund-cancelled')
      await fund(account, 5000)
      // Історичне гостьове замовлення з оплатою: без stockPostedAt скасування лише змінює статус
      // (у замовлення клієнта оплата при скасуванні пішла б на аванс).
      await settings({ stockControlEnabled: false })
      const order = await newOrder({ guest: true }).finally(() => settings({ stockControlEnabled: true }))
      await payload.update({ collection: 'orders', id: order.id, data: { paidBani: 5000, paymentState: 'partial' }, depth: 0 })
      await setStatus(order, 'cancelled')

      await pay('customer_refund', order, account, 3000)

      expect(await paymentOf(order)).toEqual({ paidBani: 2000, paymentState: 'partial', status: 'cancelled' })
      expect(await balanceOf(account)).toBe(2000)
    })

    it('нестача в касі: замовлення й каси без змін', async () => {
      const [income, empty] = [await newAccount('refund-income'), await newAccount('refund-empty')]
      const order = await newOrder()
      await pay('customer_receipt', order, income, 5000)

      const doc = await draft('customer_refund', order, empty, 5000)
      await expect(post(doc.id)).rejects.toThrow(/Insufficient funds/)

      expect(await paymentOf(order)).toMatchObject({ paidBani: 5000, paymentState: 'partial' })
      expect([await balanceOf(income), await balanceOf(empty)]).toEqual([5000, 0])
      expect(await movesOf(doc.id)).toHaveLength(0)
      expect(await statusOf(doc.id)).toBe('draft')
    })
  })

  describe('сторно', () => {
    it('сторно надходження повертає paidBani і баланс каси', async () => {
      const account = await newAccount('rev-receipt')
      const order = await newOrder()
      const receipt = await pay('customer_receipt', order, account, 10000)

      await reverse(receipt.id)

      expect(await paymentOf(order)).toEqual({ paidBani: 0, paymentState: 'unpaid', status: 'shipped' })
      expect(await balanceOf(account)).toBe(0)
      const [original, mirror] = await movesOf(receipt.id)
      expect(mirror).toMatchObject({ deltaBani: -10000, reversalOf: original.id })
    })

    it('сторно надходження відхиляється, якщо гроші клієнта вже повернули', async () => {
      const account = await newAccount('rev-receipt-paid')
      const order = await newOrder()
      const receipt = await pay('customer_receipt', order, account, 5000)
      await pay('customer_refund', order, account, 3000)

      await expect(reverse(receipt.id)).rejects.toThrow(/only 20\.00 of paid money left/)

      expect(await statusOf(receipt.id)).toBe('posted')
      expect(await paymentOf(order)).toMatchObject({ paidBani: 2000, paymentState: 'partial' })
      expect(await balanceOf(account)).toBe(2000)
    })

    it('сторно надходження відхиляється, якщо в касі недостатньо коштів', async () => {
      const account = await newAccount('rev-receipt-cash')
      const order = await newOrder()
      const receipt = await pay('customer_receipt', order, account, 5000)
      const spent = await payload.create({
        collection: 'cash-operations',
        data: { status: 'draft', operationDate: '2026-10-25T00:00:00.000Z', type: 'expense', account, amountBani: 3000, category: rent },
        ...asAdmin,
      })
      operations.push(spent.id)
      await post(spent.id)

      await expect(reverse(receipt.id)).rejects.toThrow(/Insufficient funds/)

      expect(await statusOf(receipt.id)).toBe('posted')
      expect(await paymentOf(order)).toMatchObject({ paidBani: 5000, paymentState: 'partial' })
      expect(await balanceOf(account)).toBe(2000)
    })

    it('сторно повернення повертає paidBani; по скасованому замовленню гроші йдуть на аванс', async () => {
      const account = await newAccount('rev-refund')
      const order = await newOrder()
      await pay('customer_receipt', order, account, 10000)
      const partial = await pay('customer_refund', order, account, 4000)

      await reverse(partial.id)
      expect(await paymentOf(order)).toMatchObject({ paidBani: 10000, paymentState: 'paid' })
      expect(await balanceOf(account)).toBe(10000)

      const full = await pay('customer_refund', order, account, 10000)
      await setStatus(order, 'cancelled')

      await reverse(full.id)
      expect(await statusOf(full.id)).toBe('reversed')
      expect(await paymentOf(order)).toEqual({ paidBani: 0, paymentState: 'unpaid', status: 'cancelled' })
      expect(await advanceOf(order)).toBe(10000)
      expect(await balanceOf(account)).toBe(10000)
    })

    it('гостьове: сторно повернення на скасованому замовленні відхиляється', async () => {
      const account = await newAccount('rev-refund-guest')
      const order = await newOrder({ guest: true })
      await pay('customer_receipt', order, account, 10000)
      const full = await pay('customer_refund', order, account, 10000)
      await setStatus(order, 'cancelled')

      await expect(reverse(full.id)).rejects.toThrow(/is cancelled/)
      expect(await statusOf(full.id)).toBe('posted')
      expect(await paymentOf(order)).toEqual({ paidBani: 0, paymentState: 'unpaid', status: 'cancelled' })
      expect(await balanceOf(account)).toBe(0)
    })
  })

  describe('замовлення й транзакція', () => {
    it('оплачене замовлення клієнта скасовується, оплата йде на аванс', async () => {
      const account = await newAccount('cancel-paid')
      const order = await newOrder()
      await pay('customer_receipt', order, account, 10000)

      const cancelled = await setStatus(order, 'cancelled')

      expect(cancelled).toMatchObject({ status: 'cancelled', paidBani: 0, paymentState: 'unpaid' })
      expect(await advanceOf(order)).toBe(10000)
      expect(await balanceOf(account)).toBe(10000)
    })

    it('оплачене гостьове замовлення не скасовується; після повного повернення скасування проходить', async () => {
      const account = await newAccount('cancel-paid-guest')
      const order = await newOrder({ guest: true })
      await pay('customer_receipt', order, account, 10000)

      await expect(setStatus(order, 'cancelled')).rejects.toThrow(/refund the customer/)
      expect((await orderOf(order)).status).toBe('pending')

      await pay('customer_refund', order, account, 10000)
      const cancelled = await setStatus(order, 'cancelled')

      expect(cancelled.status).toBe('cancelled')
    })

    it('відкат транзакції: cash-moves, balanceBani і paidBani без змін', async () => {
      const account = await newAccount('rollback')
      const order = await newOrder()
      const doc = await draft('customer_receipt', order, account, 4000)

      const req = await createLocalReq({ user: admin }, payload)
      await initTransaction(req)
      await payload.update({ collection: 'cash-operations', id: doc.id, data: { status: 'posted' }, req, overrideAccess: false })
      await killTransaction(req)

      expect(await balanceOf(account)).toBe(0)
      expect(await movesOf(doc.id)).toHaveLength(0)
      expect(await paymentOf(order)).toMatchObject({ paidBani: 0, paymentState: 'unpaid' })
      expect(await statusOf(doc.id)).toBe('draft')
    })

    describe('сповіщення', () => {
      beforeEach(() => {
        process.env.TELEGRAM_BOT_TOKEN = 'test-token'
        process.env.TELEGRAM_CHAT_ID = 'test-chat'
      })

      it('оплата, повернення й сторно не викликають листів і Telegram; updatedAt оновлюється', async () => {
        const account = await newAccount('notify')
        const telegram = vi.spyOn(axios, 'post').mockResolvedValue({ data: { result: { message_id: 1 } } })
        const order = await newOrder()
        // Хуки сповіщень після коміту асинхронні: даємо їм завершитись.
        await new Promise((resolve) => setTimeout(resolve, 50))
        const sendEmail = vi.mocked(payload.sendEmail)
        // Шпигуни працюють: створення замовлення надсилає і лист, і Telegram.
        expect(sendEmail).toHaveBeenCalled()
        expect(telegram).toHaveBeenCalled()
        sendEmail.mockClear()
        telegram.mockClear()

        await pay('customer_receipt', order, account, 6000)
        const refund = await pay('customer_refund', order, account, 1000)
        await reverse(refund.id)
        await new Promise((resolve) => setTimeout(resolve, 50))

        expect(sendEmail).not.toHaveBeenCalled()
        expect(telegram).not.toHaveBeenCalled()
        const doc = await orderOf(order)
        expect(new Date(doc.updatedAt).getTime()).toBeGreaterThan(new Date(order.updatedAt).getTime())
      })
    })
  })

  describe('В20: передоплата до відвантаження', () => {
    it('гостьове pending: оплата до суми замовлення; оплачене не змінюється й не видаляється; відвантаження зберігає оплату', async () => {
      const account = await newAccount('prepay-guest')
      const order = await newOrder({ guest: true, pending: true })
      expect(order.accounting?.stockPostedAt ?? null).toBeNull()

      await pay('customer_receipt', order, account, 4000)
      expect(await paymentOf(order)).toEqual({ paidBani: 4000, paymentState: 'partial', status: 'pending' })

      const over = await draft('customer_receipt', order, account, 7000)
      await expect(post(over.id)).rejects.toThrow(/Overpayment/)

      const product = idOf(order.items?.[0]?.product)
      await expect(
        payload.update({ collection: 'orders', id: order.id, user: admin, data: { items: [{ product, quantity: 2, price: 0 }] } as never }),
      ).rejects.toThrow(/paid or historical/)
      await expect(payload.delete({ collection: 'orders', id: order.id, user: admin })).rejects.toThrow(/has payments/)

      // Гість з залишком не відвантажується навіть з дозволом кредиту (В24).
      await expect(setStatus(order, 'shipped')).rejects.toMatchObject({ status: 409 })
      await pay('customer_receipt', order, account, 6000)

      const shipped = await setStatus(order, 'shipped')
      expect(shipped.accounting?.stockPostedAt).toBeTruthy()
      expect(await paymentOf(order)).toEqual({ paidBani: 10000, paymentState: 'paid', status: 'shipped' })
    })

    it('клієнт pending (В25): надходження по замовленню оплачує його одразу, відвантаження зберігає оплату', async () => {
      const account = await newAccount('prepay-customer')
      const order = await newOrder({ pending: true })

      await pay('customer_receipt', order, account, 4000)
      expect(await paymentOf(order)).toEqual({ paidBani: 4000, paymentState: 'partial', status: 'pending' })
      expect(await advanceOf(order)).toBe(0)

      const product = idOf(order.items?.[0]?.product)
      await expect(
        payload.update({ collection: 'orders', id: order.id, user: admin, data: { items: [{ product, quantity: 2, price: 0 }] } as never }),
      ).rejects.toThrow(/paid or historical/)

      await pay('customer_receipt', order, account, 6000)
      expect(await paymentOf(order)).toEqual({ paidBani: 10000, paymentState: 'paid', status: 'pending' })

      await setStatus(order, 'shipped')
      expect(await paymentOf(order)).toEqual({ paidBani: 10000, paymentState: 'paid', status: 'shipped' })
      expect(await advanceOf(order)).toBe(0)
    })

    it('клієнт pending (В25): переплата лишається авансом; сторно знімає спершу аванс, далі оплату замовлення', async () => {
      const account = await newAccount('prepay-over')
      const order = await newOrder({ pending: true })

      const receipt = await pay('customer_receipt', order, account, 12000)
      expect(await paymentOf(order)).toEqual({ paidBani: 10000, paymentState: 'paid', status: 'pending' })
      expect(await advanceOf(order)).toBe(2000)

      await reverse(receipt.id)
      expect(await paymentOf(order)).toEqual({ paidBani: 0, paymentState: 'unpaid', status: 'pending' })
      expect(await advanceOf(order)).toBe(0)
    })

    it('клієнт pending (В25): скасування повертає передоплату на аванс', async () => {
      const account = await newAccount('prepay-cancel')
      const order = await newOrder({ pending: true })

      await pay('customer_receipt', order, account, 3000)
      await setStatus(order, 'cancelled')

      expect(await paymentOf(order)).toEqual({ paidBani: 0, paymentState: 'unpaid', status: 'cancelled' })
      expect(await advanceOf(order)).toBe(3000)
    })

    describe('міграція старих передоплат', () => {
      const oid = (id: number | string) => new payload.db.collections.orders.base.Types.ObjectId(String(id))

      /** Міграція так, як її запускає Payload: `req` з відкритою транзакцією і її сесія. */
      const runMigration = async () => {
        const req = await createLocalReq({}, payload)
        await initTransaction(req)
        try {
          const session = payload.db.sessions?.[(await req.transactionID) as string]
          await migratePrepayments({ payload, req, session } as never)
          await commitTransaction(req)
        } catch (error) {
          await killTransaction(req)
          throw error
        }
      }

      /** Передоплата як до В25: гроші на авансі клієнта, замовлення не оплачене, у надходженні `order`. */
      const legacyPrepayment = async (order: Order, account: string, amountBani: number) => {
        const doc = await payload.create({
          collection: 'cash-operations',
          data: {
            status: 'draft',
            operationDate: '2026-10-25T00:00:00.000Z',
            type: 'customer_receipt',
            account,
            amountBani,
            customer: idOf(order.customer),
          },
          ...asAdmin,
        })
        operations.push(doc.id)
        await post(doc.id)
        await payload.db.collections['cash-operations'].collection.updateOne({ _id: oid(doc.id) }, { $set: { order: oid(order.id) } })
        return doc
      }

      const allocationsOf = async (order: Order) =>
        (
          await payload.find({
            collection: 'customer-moves',
            where: { order: { equals: order.id }, kind: { equals: 'allocation' } },
            depth: 0,
          })
        ).docs.map((move) => ({ docId: move.docId, orderDeltaBani: move.orderDeltaBani }))

      it('передоплата переходить з авансу в замовлення, переплата лишається авансом; повторний запуск нічого не змінює', async () => {
        const account = await newAccount('migrate-prepay')
        const partial = await newOrder({ pending: true })
        const over = await newOrder({ pending: true })
        // Аванс без зв'язку з замовленням міграція не чіпає: його погасить відвантаження.
        const unrelated = await newOrder({ pending: true })

        const partialReceipt = await legacyPrepayment(partial, account, 4000)
        const overReceipt = await legacyPrepayment(over, account, 12000)
        const advance = await payload.create({
          collection: 'cash-operations',
          data: {
            status: 'draft',
            operationDate: '2026-10-25T00:00:00.000Z',
            type: 'customer_receipt',
            account,
            amountBani: 3000,
            customer: idOf(unrelated.customer),
          },
          ...asAdmin,
        })
        operations.push(advance.id)
        await post(advance.id)

        expect(await paymentOf(partial)).toEqual({ paidBani: 0, paymentState: 'unpaid', status: 'pending' })
        expect(await advanceOf(partial)).toBe(4000)

        await runMigration()

        expect(await paymentOf(partial)).toEqual({ paidBani: 4000, paymentState: 'partial', status: 'pending' })
        expect(await advanceOf(partial)).toBe(0)
        expect(await allocationsOf(partial)).toEqual([{ docId: String(partialReceipt.id), orderDeltaBani: 4000 }])
        expect(await paymentOf(over)).toEqual({ paidBani: 10000, paymentState: 'paid', status: 'pending' })
        expect(await advanceOf(over)).toBe(2000)
        expect(await allocationsOf(over)).toEqual([{ docId: String(overReceipt.id), orderDeltaBani: 10000 }])
        expect(await paymentOf(unrelated)).toEqual({ paidBani: 0, paymentState: 'unpaid', status: 'pending' })
        expect(await advanceOf(unrelated)).toBe(3000)

        await runMigration()
        expect(await paymentOf(partial)).toEqual({ paidBani: 4000, paymentState: 'partial', status: 'pending' })
        expect(await allocationsOf(over)).toHaveLength(1)
        expect(await advanceOf(over)).toBe(2000)

        // Кеш оплат і авансів збігається з журналом.
        const ids = new Set([partial, over, unrelated].flatMap((order) => [String(order.id), idOf(order.customer)]))
        const discrepancies = await checkCashCache(await createLocalReq({}, payload))
        expect(discrepancies.filter((item) => 'id' in item && ids.has(String(item.id)))).toEqual([])
      })

      it('сторнована передоплата й гроші, яких уже немає на авансі, не переносяться', async () => {
        const account = await newAccount('migrate-prepay-gone')
        const reversed = await newOrder({ pending: true })
        const spent = await newOrder({ pending: true })

        const receipt = await legacyPrepayment(reversed, account, 5000)
        await reverse(receipt.id)
        await legacyPrepayment(spent, account, 5000)
        // Частину авансу вже повернули клієнту.
        const refund = await payload.create({
          collection: 'cash-operations',
          data: {
            status: 'draft',
            operationDate: '2026-10-25T00:00:00.000Z',
            type: 'customer_refund',
            account,
            amountBani: 2000,
            customer: idOf(spent.customer),
          },
          ...asAdmin,
        })
        operations.push(refund.id)
        await post(refund.id)

        await runMigration()

        expect(await paymentOf(reversed)).toEqual({ paidBani: 0, paymentState: 'unpaid', status: 'pending' })
        expect(await advanceOf(reversed)).toBe(0)
        expect(await paymentOf(spent)).toEqual({ paidBani: 3000, paymentState: 'partial', status: 'pending' })
        expect(await advanceOf(spent)).toBe(0)
      })
    })

    it('аванс клієнта не гасить інше невідвантажене замовлення, а «Прийняти оплату» його враховує', async () => {
      const account = await newAccount('prepay-advance')
      const order = await newOrder({ pending: true })
      const customer = idOf(order.customer)

      const advance = await payload.create({
        collection: 'cash-operations',
        data: { status: 'draft', operationDate: '2026-10-25T00:00:00.000Z', type: 'customer_receipt', account, amountBani: 3000, customer },
        ...asAdmin,
      })
      operations.push(advance.id)
      await post(advance.id)
      expect(await paymentOf(order)).toEqual({ paidBani: 0, paymentState: 'unpaid', status: 'pending' })
      expect(await advanceOf(order)).toBe(3000)

      const accept = async () => {
        const req = await createLocalReq({ user: { ...admin, collection: 'users' } as never }, payload)
        req.routeParams = { id: order.id }
        const response = await acceptPayment.handler(req)
        return { status: response.status, body: (await response.json()) as { id?: string; message?: string } }
      }

      const state = async () => {
        const req = await createLocalReq({ user: { ...admin, collection: 'users' } as never }, payload)
        req.routeParams = { id: order.id }
        const response = await acceptPaymentState.handler(req)
        return { status: response.status, body: (await response.json()) as { available: boolean; message?: string } }
      }

      // Аванс покриває лише частину: кнопка активна.
      expect(await state()).toEqual({ status: 200, body: { available: true, dueBani: 7000, carrierFeeBp: 300 } })

      const first = await accept()
      expect(first.status).toBe(201)
      operations.push(String(first.body.id))
      const receipt = await payload.findByID({ collection: 'cash-operations', id: String(first.body.id), depth: 0 })
      expect(receipt.amountBani).toBe(7000)

      await payload.update({ collection: 'cash-operations', id: receipt.id, data: { account }, ...asAdmin })
      await post(receipt.id)
      expect(await paymentOf(order)).toEqual({ paidBani: 10000, paymentState: 'paid', status: 'pending' })
      expect(await advanceOf(order)).toBe(0)

      // Сплачене: кнопка неактивна з причиною.
      const paid = await state()
      expect(paid.body.available).toBe(false)
      expect(paid.body.message).toEqual(expect.any(String))
    })

    it('аванс покриває весь залишок: кнопка «Прийняти оплату» неактивна, POST відмовляє тією самою причиною', async () => {
      const account = await newAccount('prepay-covered')
      const order = await newOrder({ pending: true })
      const customer = idOf(order.customer)

      const advance = await payload.create({
        collection: 'cash-operations',
        data: { status: 'draft', operationDate: '2026-10-25T00:00:00.000Z', type: 'customer_receipt', account, amountBani: 12000, customer },
        ...asAdmin,
      })
      operations.push(advance.id)
      await post(advance.id)
      expect(await advanceOf(order)).toBe(12000)

      const call = async (endpoint: typeof acceptPayment) => {
        const req = await createLocalReq({ user: { ...admin, collection: 'users' } as never }, payload)
        req.routeParams = { id: order.id }
        const response = await endpoint.handler(req)
        return { status: response.status, body: (await response.json()) as { available?: boolean; id?: string; message?: string } }
      }

      const state = await call(acceptPaymentState)
      expect(state.status).toBe(200)
      expect(state.body.available).toBe(false)

      const accept = await call(acceptPayment)
      expect(accept.status).toBe(409)
      expect(accept.body.id).toBeUndefined()
      expect(accept.body.message).toBe(state.body.message)
    })
  })

  describe('В29: залишок надходження — боргом або на витрати', () => {
    const writeOffOf = async (receipt: number | string) => {
      const { docs } = await payload.find({ collection: 'cash-operations', where: { feeFor: { equals: receipt } }, depth: 0 })
      operations.push(...docs.map((doc) => doc.id))
      return docs
    }

    const receipt = async (
      order: Order | null,
      account: string,
      amountBani: number,
      extra: { remainder?: 'credit' | 'expense'; remainderCategory?: string; customer?: string; carrierFee?: boolean } = {},
    ) => {
      const doc = await payload.create({
        collection: 'cash-operations',
        data: {
          status: 'draft',
          operationDate: '2026-10-25T00:00:00.000Z',
          type: 'customer_receipt',
          account,
          amountBani,
          ...(order ? { order: order.id } : {}),
          comment: 'COD',
          ...extra,
        },
        ...asAdmin,
      })
      operations.push(doc.id)
      return doc
    }

    beforeEach(async () => {
      await settings({ deliveryFeeCategory: delivery, carrierFeeBp: null })
    })

    it('на витрати: замовлення оплачене повністю, в касі фактична сума, залишок — витрата статті з налаштувань без руху каси', async () => {
      const account = await newAccount('wo')
      const order = await newOrder()
      const doc = await post((await receipt(order, account, 9700, { remainder: 'expense' })).id)

      expect(doc).toMatchObject({ status: 'posted', amountBani: 9700, writeOffBani: 300 })
      expect(await paymentOf(order)).toMatchObject({ paidBani: 10000, paymentState: 'paid' })
      expect(await balanceOf(account)).toBe(9700)
      expect((await movesOf(doc.id)).map((move) => move.deltaBani)).toEqual([9700])

      const [expense, ...rest] = await writeOffOf(doc.id)
      expect(rest).toHaveLength(0)
      expect(expense).toMatchObject({ type: 'expense', status: 'posted', amountBani: 300, operationDate: doc.operationDate })
      expect([idOf(expense.account), idOf(expense.category), idOf(expense.createdBy)]).toEqual([account, delivery, String(admin.id)])
      expect(expense.comment).toBe(`${doc.number} · COD`)
      expect(await movesOf(expense.id)).toHaveLength(0)
    })

    it('на витрати з обраною статтею', async () => {
      const account = await newAccount('wo-category')
      const doc = await post((await receipt(await newOrder(), account, 9000, { remainder: 'expense', remainderCategory: rent })).id)

      const [expense] = await writeOffOf(doc.id)
      expect(expense).toMatchObject({ amountBani: 1000 })
      expect(idOf(expense.category)).toBe(rent)
    })

    it('боргом (типово): часткова оплата, витрати немає', async () => {
      const account = await newAccount('wo-credit')
      const order = await newOrder()
      const doc = await post((await receipt(order, account, 9700)).id)

      expect(doc.remainder).toBe('credit')
      expect(doc.writeOffBani ?? null).toBeNull()
      expect(await writeOffOf(doc.id)).toHaveLength(0)
      expect(await paymentOf(order)).toMatchObject({ paidBani: 9700, paymentState: 'partial' })
    })

    it('на витрати, але сума покриває залишок — витрати немає', async () => {
      const account = await newAccount('wo-full')
      const order = await newOrder()
      const doc = await post((await receipt(order, account, 10000, { remainder: 'expense' })).id)

      expect(doc.writeOffBani ?? null).toBeNull()
      expect(await writeOffOf(doc.id)).toHaveLength(0)
      expect(await paymentOf(order)).toMatchObject({ paidBani: 10000, paymentState: 'paid' })
    })

    it('на витрати без замовлення — відмова', async () => {
      const account = await newAccount('wo-no-order')
      await expect(receipt(null, account, 9700, { remainder: 'expense', customer: await newCustomer() })).rejects.toThrow(
        /only for a receipt with an order/,
      )
    })

    it('без статті ні у формі, ні в налаштуваннях надходження не проводиться', async () => {
      await settings({ deliveryFeeCategory: null })
      const account = await newAccount('wo-no-category')
      const order = await newOrder()
      const doc = await receipt(order, account, 9700, { remainder: 'expense' })

      await expect(post(doc.id)).rejects.toThrow(/write-off category/)

      expect(await statusOf(doc.id)).toBe('draft')
      expect(await writeOffOf(doc.id)).toHaveLength(0)
      expect(await balanceOf(account)).toBe(0)
      expect(await paymentOf(order)).toMatchObject({ paidBani: 0, paymentState: 'unpaid' })
    })

    it('сторно надходження сторнує й витрату; саму витрату окремо не сторнують', async () => {
      const account = await newAccount('wo-reverse')
      const order = await newOrder()
      const doc = await post((await receipt(order, account, 9700, { remainder: 'expense' })).id)
      const [expense] = await writeOffOf(doc.id)

      await expect(reverse(expense.id)).rejects.toThrow(new RegExp(`receipt ${doc.number}`))
      expect(await statusOf(expense.id)).toBe('posted')

      await reverse(doc.id)

      expect(await statusOf(doc.id)).toBe('reversed')
      expect(await payload.findByID({ collection: 'cash-operations', id: expense.id })).toMatchObject({
        status: 'reversed',
        reversalReason: 'entered by mistake',
      })
      expect(await balanceOf(account)).toBe(0)
      expect(await paymentOf(order)).toMatchObject({ paidBani: 0, paymentState: 'unpaid' })
      expect(await advanceOf(order)).toBe(0)
    })

    it('feeFor і writeOffBani вручну не ставляться', async () => {
      const account = await newAccount('wo-manual')
      const first = await pay('customer_receipt', await newOrder(), account, 10000)
      const expense = await payload.create({
        collection: 'cash-operations',
        data: { status: 'draft', operationDate: '2026-10-25T00:00:00.000Z', type: 'expense', account, amountBani: 100, category: rent, feeFor: first.id },
        ...asAdmin,
      })
      operations.push(expense.id)
      const draftReceipt = await payload.create({
        collection: 'cash-operations',
        data: { status: 'draft', operationDate: '2026-10-25T00:00:00.000Z', type: 'customer_receipt', account, amountBani: 100, order: (await newOrder()).id, writeOffBani: 500 },
        ...asAdmin,
      })
      operations.push(draftReceipt.id)

      expect(expense.feeFor ?? null).toBeNull()
      expect(draftReceipt.writeOffBani ?? null).toBeNull()
    })

    it('«Доставка %» без відсотка в налаштуваннях: 3 % — витрата статті доставки без руху каси', async () => {
      const account = await newAccount('wo-carrier')
      const order = await newOrder()
      // Сума з форми не важлива: при проведенні її рахує сервер від залишку до сплати.
      const draftDoc = await receipt(order, account, 5000, { carrierFee: true })
      expect(draftDoc.remainder).toBe('expense')
      const doc = await post(draftDoc.id)

      expect(doc).toMatchObject({ status: 'posted', amountBani: 9700, writeOffBani: 300 })
      expect(await paymentOf(order)).toMatchObject({ paidBani: 10000, paymentState: 'paid' })
      expect(await balanceOf(account)).toBe(9700)
      const [expense] = await writeOffOf(doc.id)
      expect(expense).toMatchObject({ amountBani: 300 })
      expect(idOf(expense.category)).toBe(delivery)
      expect(await movesOf(expense.id)).toHaveLength(0)
    })

    it('«Доставка %» з відсотком з налаштувань обліку; його ж віддає GET «Прийняти оплату»', async () => {
      await settings({ carrierFeeBp: 250 })
      const account = await newAccount('wo-carrier-bp')
      const order = await newOrder()

      const req = await createLocalReq({ user: { ...admin, collection: 'users' } as never }, payload)
      req.routeParams = { id: order.id }
      const state = (await (await acceptPaymentState.handler(req)).json()) as { carrierFeeBp?: number }
      expect(state.carrierFeeBp).toBe(250)

      const doc = await post((await receipt(order, account, 10000, { carrierFee: true })).id)
      expect(doc).toMatchObject({ amountBani: 9750, writeOffBani: 250 })
      expect(await paymentOf(order)).toMatchObject({ paidBani: 10000, paymentState: 'paid' })
    })

    it('«Доставка %» без замовлення — відмова; галочка знята — стара логіка', async () => {
      const account = await newAccount('wo-carrier-off')
      await expect(receipt(null, account, 9700, { carrierFee: true, customer: await newCustomer() })).rejects.toThrow(
        /only for a receipt with an order/,
      )

      const order = await newOrder()
      const doc = await post((await receipt(order, account, 9700, { carrierFee: false })).id)
      expect(doc).toMatchObject({ amountBani: 9700, remainder: 'credit' })
      expect(doc.writeOffBani ?? null).toBeNull()
      expect(await paymentOf(order)).toMatchObject({ paidBani: 9700, paymentState: 'partial' })
    })

    it('«Прийняти оплату» підставляє статтю з налаштувань', async () => {
      const order = await newOrder()
      await newAccount('wo-accept')
      const req = await createLocalReq({ user: { ...admin, collection: 'users' } as never }, payload)
      req.routeParams = { id: order.id }
      const response = await acceptPayment.handler(req)
      const { id } = (await response.json()) as { id: string }
      operations.push(id)

      const draftDoc = await payload.findByID({ collection: 'cash-operations', id, depth: 0 })
      expect(draftDoc).toMatchObject({ remainder: 'credit', amountBani: 10000 })
      expect(idOf(draftDoc.remainderCategory)).toBe(delivery)
    })
  })
})
