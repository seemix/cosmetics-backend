import axios from 'axios'
import { createLocalReq, getPayload, type Endpoint, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { quickSale, quickSaleConfig, quickSaleProducts, type QuickSaleConfig, type QuickSaleProduct } from '@/collections/Orders/endpoints/quickSale'
import config from '@/payload.config'
import type { Order, User } from '@/payload-types'

import { TestData } from './helpers/fixtures'
import { silenceSideEffects } from './helpers/orderCall'
import { type AuthUser, cleanupStock, createAdmin, deleteDocumentsDirectly, qtyAt, stockUp } from './helpers/stock'

let payload: Payload
let data: TestData
let admin: AuthUser
let manager: AuthUser
let customer: AuthUser
let brand: string
let warehouse: string
let otherWarehouse: string
let cash: string
let bank: string
let previousSettings: Record<string, unknown>

const tag = `QSALE-${Date.now()}`
const products: string[] = []
const accounts: string[] = []
let notQuick: string

const idOf = (value: unknown) => String(typeof value === 'object' && value ? (value as { id: unknown }).id : value)

type Result<T> = { status: number; body: T & { message?: string; errors?: Array<{ message: string }> } }

const call = async <T,>(endpoint: Endpoint, user: AuthUser | null, init: { body?: unknown; query?: Record<string, string> } = {}): Promise<Result<T>> => {
  const req = await createLocalReq({ user: user ? ({ ...user, collection: 'users' } as User) : undefined }, payload)
  if (init.body !== undefined) req.data = init.body as Record<string, unknown>
  req.query = init.query ?? {}
  const response = await endpoint.handler(req)
  return { status: response.status, body: (await response.json()) as Result<T>['body'] }
}

const sell = (user: AuthUser | null, body: unknown) => call<{ doc?: Order }>(quickSale, user, { body })

const settings = (quick: { warehouse?: string | null; priceType?: string }) =>
  payload.updateGlobal({ slug: 'accounting-settings', data: { quickSale: quick } as never, depth: 0 })

/** Товар 100 лей роздріб / 80 опт, 10 шт. на складі швидкої продажі. */
const newProduct = async () => {
  const id = String((await data.product({ brand, retailPrice: 100, wholesalePrice: 80 })).id)
  products.push(id)
  await stockUp(payload, id, warehouse, 10, 10 * 5000)
  return id
}

describe('Швидка продажа', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    data = new TestData(payload)
    silenceSideEffects(payload)
    admin = await createAdmin(payload, data)
    const asRole = async (roles: string[]) =>
      ({ ...(await payload.update({ collection: 'users', id: (await data.user()).id, data: { roles } as never })), collection: 'users' }) as AuthUser
    manager = await asRole(['manager'])
    customer = await asRole(['customer'])
    brand = String((await data.brand()).id)
    warehouse = String((await payload.create({ collection: 'warehouses', data: { name: tag, code: tag } })).id)
    otherWarehouse = String((await payload.create({ collection: 'warehouses', data: { name: `${tag}-o`, code: `${tag}-o` } })).id)

    for (const kind of ['cash', 'bank'] as const) {
      const doc = await payload.create({
        collection: 'cash-accounts',
        data: { name: `${tag}-${kind}`, code: `${tag}-${kind}`, kind, isActive: true, availableForQuickSale: true },
      })
      accounts.push(String(doc.id))
    }
    ;[cash, bank] = accounts
    // Активна, але без прапорця швидких продаж.
    const plain = await payload.create({ collection: 'cash-accounts', data: { name: `${tag}-plain`, code: `${tag}-plain`, kind: 'cash', isActive: true } })
    notQuick = String(plain.id)
    accounts.push(notQuick)

    const before = await payload.findGlobal({ slug: 'accounting-settings', depth: 0 })
    previousSettings = {
      stockControlEnabled: before.stockControlEnabled ?? false,
      defaultAdminWarehouse: before.defaultAdminWarehouse ? idOf(before.defaultAdminWarehouse) : null,
      quickSale: {
        warehouse: before.quickSale?.warehouse ? idOf(before.quickSale.warehouse) : null,
        priceType: before.quickSale?.priceType ?? 'retail',
      },
    }
    // Склад замовлень адмінки інший: швидка продажа має списувати зі свого.
    await payload.updateGlobal({
      slug: 'accounting-settings',
      data: { stockControlEnabled: true, defaultAdminWarehouse: otherWarehouse, quickSale: { warehouse, priceType: 'retail' } } as never,
    })
  })

  afterAll(async () => {
    await payload.updateGlobal({ slug: 'accounting-settings', data: { stockControlEnabled: previousSettings.stockControlEnabled } as never })
    await payload.updateGlobal({ slug: 'accounting-settings', data: previousSettings as never }).catch(() => {})
    const operations = await payload.find({ collection: 'cash-operations', where: { account: { in: accounts } }, pagination: false, depth: 0 })
    await deleteDocumentsDirectly(payload, 'cash-operations', operations.docs.map((doc) => doc.id))
    await payload.delete({ collection: 'cash-moves', where: { account: { in: accounts } } })
    await deleteDocumentsDirectly(payload, 'cash-accounts', accounts)
    const orders = await payload.find({ collection: 'orders', where: { 'items.product': { in: products } }, pagination: false, depth: 0 })
    await deleteDocumentsDirectly(payload, 'orders', orders.docs.map((doc) => doc.id))
    await cleanupStock(payload, products, [warehouse, otherWarehouse])
    await deleteDocumentsDirectly(payload, 'warehouses', [warehouse, otherWarehouse])
    await data.cleanup()
  })

  it('конфіг: склад і тип цін з налаштувань, активні каси для швидких продаж; manager теж', async () => {
    await settings({ warehouse, priceType: 'wholesale' })
    const { status, body } = await call<QuickSaleConfig>(quickSaleConfig, manager)

    expect(status).toBe(200)
    expect(body.warehouse).toBe(warehouse)
    expect(body.warehouses).toEqual(expect.arrayContaining([{ id: warehouse, name: tag }, { id: otherWarehouse, name: `${tag}-o` }]))
    expect(body.priceType).toBe('wholesale')
    expect(body.accounts).toEqual(expect.arrayContaining([{ id: cash, name: `${tag}-cash`, kind: 'cash' }]))
    expect(body.accounts.map((account) => account.id)).not.toContain(notQuick)
    await settings({ warehouse, priceType: 'retail' })
  })

  it('пошук за артикулом: ціна за типом цін і доступний залишок на складі продажу', async () => {
    const product = await newProduct()
    const { article } = await payload.findByID({ collection: 'products', id: product, depth: 0 })

    const retail = await call<{ docs: QuickSaleProduct[] }>(quickSaleProducts, manager, { query: { q: article } })
    expect(retail.status).toBe(200)
    expect(retail.body.docs).toEqual([{ id: product, title: expect.any(String), article, price: 100, available: 10 }])

    const wholesale = await call<{ docs: QuickSaleProduct[] }>(quickSaleProducts, manager, { query: { ids: product, priceType: 'wholesale' } })
    expect(wholesale.body.docs[0]).toMatchObject({ id: product, price: 80 })

    const other = await call<{ docs: QuickSaleProduct[] }>(quickSaleProducts, manager, { query: { ids: product, warehouse: otherWarehouse } })
    expect(other.body.docs[0]).toMatchObject({ id: product, available: 0 })
  })

  it('обраний склад замість складу з налаштувань', async () => {
    const product = await newProduct()
    await stockUp(payload, product, otherWarehouse, 5, 5 * 5000)
    const { status, body } = await sell(manager, { items: [{ product, quantity: 2 }], account: cash, warehouse: otherWarehouse })

    expect(status).toBe(201)
    expect(idOf(body.doc?.warehouse)).toBe(otherWarehouse)
    expect(await qtyAt(payload, product, otherWarehouse)).toBe(3)
    expect(await qtyAt(payload, product, warehouse)).toBe(10)
  })

  it('каса без прапорця швидких продаж: 400, нічого не зберігається', async () => {
    const product = await newProduct()
    const { status, body } = await sell(admin, { items: [{ product, quantity: 1 }], account: notQuick })

    expect(status).toBe(400)
    expect(body.message).toContain('account')
    expect((await payload.count({ collection: 'orders', where: { 'items.product': { equals: product } } })).totalDocs).toBe(0)
  })

  it('неактивний обраний склад: 400', async () => {
    const product = await newProduct()
    const inactive = String((await payload.create({ collection: 'warehouses', data: { name: `${tag}-x`, code: `${tag}-x`, isActive: false } })).id)
    const { status, body } = await sell(admin, { items: [{ product, quantity: 1 }], account: cash, warehouse: inactive })
    await deleteDocumentsDirectly(payload, 'warehouses', [inactive])

    expect(status).toBe(400)
    expect(body.message).toContain('warehouse')
  })

  it('продаж за оптовими цінами: проведене оплачене замовлення без клієнта зі складу швидкої продажі', async () => {
    const product = await newProduct()
    const { status, body } = await sell(manager, { items: [{ product, quantity: 3 }], account: bank, priceType: 'wholesale' })

    expect(status).toBe(201)
    expect(body.message).toContain(body.doc?.orderNumber)
    const order = await payload.findByID({ collection: 'orders', id: String(body.doc?.id), depth: 0 })
    expect(order).toMatchObject({ status: 'shipped', total: 240, paidBani: 24000, paymentState: 'paid', paymentType: 'transfer', source: 'admin', quickSale: true })
    expect(order.customer ?? null).toBeNull()
    expect(idOf(order.warehouse)).toBe(warehouse)
    expect(idOf(order.createdBy)).toBe(String(manager.id))
    expect(order.items?.[0]?.price).toBe(80)
    expect(await qtyAt(payload, product, warehouse)).toBe(7)

    const receipts = await payload.find({ collection: 'cash-operations', where: { order: { equals: order.id } }, depth: 0 })
    expect(receipts.docs).toEqual([expect.objectContaining({ status: 'posted', account: bank, amountBani: 24000 })])
  })

  it('продаж без сповіщень: ні листа, ні повідомлення в Telegram', async () => {
    vi.stubEnv('TELEGRAM_BOT_TOKEN', 'test-token')
    vi.stubEnv('TELEGRAM_CHAT_ID', 'test-chat')
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ data: { result: { message_id: 42 } } })
    vi.mocked(payload.sendEmail).mockClear()
    try {
      const product = await newProduct()
      const { status, body } = await sell(admin, { items: [{ product, quantity: 1 }], account: cash })

      expect(status).toBe(201)
      expect(post).not.toHaveBeenCalled()
      expect(payload.sendEmail).not.toHaveBeenCalled()
      const order = await payload.findByID({ collection: 'orders', id: String(body.doc?.id), depth: 0 })
      expect(order.telegramMessageId ?? null).toBeNull()
    } finally {
      post.mockRestore()
      vi.unstubAllEnvs()
    }
  })

  it('без типу цін у запиті береться тип з налаштувань', async () => {
    await settings({ warehouse, priceType: 'wholesale' })
    const product = await newProduct()
    const { status, body } = await sell(admin, { items: [{ product, quantity: 1 }], account: cash })
    await settings({ warehouse, priceType: 'retail' })

    expect(status).toBe(201)
    expect(body.doc).toMatchObject({ total: 80, paymentType: 'cash' })
  })

  it('знижка manager: сума й оплата в касу менші на знижку', async () => {
    const product = await newProduct()
    const { status, body } = await sell(manager, { items: [{ product, quantity: 2 }], account: cash, discount: 15.5 })

    expect(status).toBe(201)
    const order = await payload.findByID({ collection: 'orders', id: String(body.doc?.id), depth: 0 })
    expect(order).toMatchObject({ discount: 15.5, total: 184.5, paidBani: 18450, paymentState: 'paid', status: 'shipped' })
    const receipts = await payload.find({ collection: 'cash-operations', where: { order: { equals: order.id } }, depth: 0 })
    expect(receipts.docs).toEqual([expect.objectContaining({ status: 'posted', amountBani: 18450 })])
  })

  it('знижка не менша за суму продажу: 400, нічого не зберігається', async () => {
    const product = await newProduct()
    for (const discount of [100, 150]) {
      const { status, body } = await sell(admin, { items: [{ product, quantity: 1 }], account: cash, discount })
      expect(status, String(discount)).toBe(400)
      expect(body.message).toBeTruthy()
    }
    expect((await payload.count({ collection: 'orders', where: { 'items.product': { equals: product } } })).totalDocs).toBe(0)
    expect(await qtyAt(payload, product, warehouse)).toBe(10)
  })

  it('нестача товару: нічого не зберігається', async () => {
    const product = await newProduct()
    const { status } = await sell(admin, { items: [{ product, quantity: 11 }], account: cash })

    expect(status).toBe(409)
    expect((await payload.count({ collection: 'orders', where: { 'items.product': { equals: product } } })).totalDocs).toBe(0)
    expect(await qtyAt(payload, product, warehouse)).toBe(10)
  })

  it('склад не обрано й не задано в налаштуваннях: 409', async () => {
    const product = await newProduct()
    await settings({ warehouse: null })
    const { status, body } = await sell(admin, { items: [{ product, quantity: 1 }], account: cash })
    await settings({ warehouse })

    expect(status).toBe(409)
    expect(body.message).toBeTruthy()
  })

  it('неправильне тіло: 400 з переліком полів', async () => {
    const { status, body } = await sell(admin, { items: [{ product: 'x', quantity: 0 }], account: '', priceType: 'vip', discount: -1 })

    expect(status).toBe(400)
    expect(body.message).toContain('items.0.product')
    expect(body.message).toContain('items.0.quantity')
    expect(body.message).toContain('account')
    expect(body.message).toContain('priceType')
    expect(body.message).toContain('discount')

    const product = await newProduct()
    for (const discount of [0.001, '10']) {
      const bad = await sell(admin, { items: [{ product, quantity: 1 }], account: cash, discount })
      expect(bad.status, String(discount)).toBe(400)
      expect(bad.body.message).toContain('discount')
    }
  })

  it('customer і гість: 403', async () => {
    for (const user of [customer, null]) {
      expect((await call(quickSaleConfig, user)).status).toBe(403)
      expect((await call(quickSaleProducts, user, { query: { q: 'a' } })).status).toBe(403)
      expect((await sell(user, {})).status).toBe(403)
    }
  })
})
