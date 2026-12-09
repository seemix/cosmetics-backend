import { APIError, getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import config from '@/payload.config'
import type { Order } from '@/payload-types'

import { TestData } from './helpers/fixtures'
import { silenceSideEffects } from './helpers/orderCall'
import { shipOnCredit } from './helpers/ship'
import {
  cleanupStock,
  costOf,
  createAdmin,
  deleteDocumentsDirectly,
  movesOfDoc,
  qtyAt,
  stockUp,
  type AuthUser,
} from './helpers/stock'

let payload: Payload
let data: TestData
let admin: AuthUser
let brand: string
let warehouse: string
let buyer: string
let previousSettings: Record<string, unknown>

const tag = `OCNL-${Date.now()}`
const products: string[] = []
const warehouses: string[] = []
const orders: string[] = []

const idOf = (value: unknown) => String(typeof value === 'object' && value ? (value as { id: unknown }).id : value)

const settings = (patch: Record<string, unknown>) =>
  payload.updateGlobal({ slug: 'accounting-settings', data: patch as never })

const newProduct = async () => {
  const id = String((await data.product({ brand, retailPrice: 100 })).id)
  products.push(id)
  return id
}

const setStatus = (order: Order, status: Order['status']) =>
  payload.update({ collection: 'orders', id: order.id, user: admin, data: { status }, depth: 0, context: shipOnCredit })

/**
 * Відвантажене замовлення з адмінки на тестовому складі: проводиться, якщо облік увімкнено (В20).
 * Замовлення клієнта відвантажується в кредит; гостьове лише повністю оплачене (В24).
 */
const adminOrder = async (product: string, quantity: number, { paidGuest = false } = {}): Promise<Order> => {
  const order = await payload.create({
    collection: 'orders',
    user: admin,
    data: { items: [{ product, quantity, price: 0 }], total: 0, ...(paidGuest ? {} : { status: 'shipped', customer: buyer }) } as never,
    depth: 0,
    context: shipOnCredit,
  })
  orders.push(String(order.id))
  if (!paidGuest) return order

  await payload.update({ collection: 'orders', id: order.id, data: { paidBani: order.accounting?.revenueBani ?? 0 }, depth: 0 })
  return setStatus(order, 'shipped')
}

const rejection = (promise: Promise<unknown>) => promise.then(() => null, (reason: unknown) => reason)

describe('S2.5: скасування замовлення', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    data = new TestData(payload)
    silenceSideEffects(payload)
    admin = await createAdmin(payload, data)
    brand = String((await data.brand()).id)
    buyer = String((await data.user()).id)

    const doc = await payload.create({ collection: 'warehouses', data: { name: `${tag} shop`, code: `${tag}-shop` } })
    warehouse = String(doc.id)
    warehouses.push(warehouse)

    const before = await payload.findGlobal({ slug: 'accounting-settings', depth: 0 })
    previousSettings = {
      stockControlEnabled: before.stockControlEnabled ?? false,
      defaultAdminWarehouse: before.defaultAdminWarehouse ? idOf(before.defaultAdminWarehouse) : null,
      lockedUntil: before.lockedUntil ?? null,
    }
    await settings({ stockControlEnabled: true, defaultAdminWarehouse: warehouse, lockedUntil: null })
  })

  afterAll(async () => {
    // Спершу прапорець окремо: решта тестів не повинна працювати з увімкненим обліком.
    await settings({ stockControlEnabled: previousSettings.stockControlEnabled === true })
    await settings(previousSettings).catch(() => {})
    // Проведені замовлення хук видалення не дає прибрати.
    await deleteDocumentsDirectly(payload, 'orders', orders)
    // Відвантаження в кредит пише баланс клієнта (В24).
    await payload.delete({ collection: 'customer-moves', where: { customer: { equals: buyer } } })
    await payload.delete({ collection: 'customer-balances', where: { customer: { equals: buyer } } })
    await cleanupStock(payload, products, warehouses)
    await data.cleanup()
    vi.restoreAllMocks()
  })

  it('продаж 3, скасування: повертає кількість і рівно собівартість продажу (розд. 5.3)', async () => {
    const product = await newProduct()
    await stockUp(payload, product, warehouse, 14, 173735)

    const order = await adminOrder(product, 3)
    expect(order.accounting?.cogsBani).toBe(37229)
    expect(await costOf(payload, product)).toEqual({ qty: 11, valueBani: 136506 })

    const cancelled = await setStatus(order, 'cancelled')
    expect(cancelled.status).toBe('cancelled')
    expect(cancelled.accounting?.cancelledAt).toBeTruthy()
    expect(cancelled.accounting?.cogsBani).toBe(37229)

    expect(await qtyAt(payload, product, warehouse)).toBe(14)
    expect(await costOf(payload, product)).toEqual({ qty: 14, valueBani: 173735 })

    const [sale, cancel] = await movesOfDoc(payload, 'orders', order.id)
    expect(sale).toMatchObject({ moveType: 'sale', qtyDelta: -3, valueDeltaBani: -37229 })
    expect(cancel).toMatchObject({
      moveType: 'sale_cancel',
      qtyDelta: 3,
      valueDeltaBani: 37229,
      docNumber: order.orderNumber,
    })
    expect(idOf(cancel.reversalOf)).toBe(String(sale.id))
    expect(idOf(cancel.warehouse)).toBe(warehouse)
    expect(new Date(cancel.date).toISOString()).toBe(new Date(cancelled.accounting!.cancelledAt!).toISOString())
  })

  it('відвантажене замовлення теж скасовується з поверненням залишку (В5)', async () => {
    const product = await newProduct()
    await stockUp(payload, product, warehouse, 2, 2000)

    const order = await adminOrder(product, 2)
    await setStatus(order, 'shipped')
    await setStatus(order, 'cancelled')

    expect(await qtyAt(payload, product, warehouse)).toBe(2)
    expect(await costOf(payload, product)).toEqual({ qty: 2, valueBani: 2000 })
  })

  it('з cancelled вийти не можна; повторне збереження зі статусом cancelled не повертає вдруге', async () => {
    const product = await newProduct()
    await stockUp(payload, product, warehouse, 2, 2000)

    const order = await adminOrder(product, 1)
    await setStatus(order, 'cancelled')

    const error = await rejection(setStatus(order, 'pending'))
    expect(error).toBeInstanceOf(APIError)
    expect((error as APIError).status).toBe(409)

    await setStatus(order, 'cancelled')
    expect(await qtyAt(payload, product, warehouse)).toBe(2)
    expect(await movesOfDoc(payload, 'orders', order.id)).toHaveLength(2)
    expect((await payload.findByID({ collection: 'orders', id: order.id, depth: 0 })).status).toBe('cancelled')
  })

  it('історичне замовлення (без проведення) лише змінює статус', async () => {
    const product = await newProduct()
    await stockUp(payload, product, warehouse, 2, 2000)
    await settings({ stockControlEnabled: false })

    try {
      const order = await adminOrder(product, 1)
      const cancelled = await setStatus(order, 'cancelled')

      expect(cancelled.status).toBe('cancelled')
      expect(cancelled.accounting?.cancelledAt ?? null).toBeNull()
      expect(await qtyAt(payload, product, warehouse)).toBe(2)
      expect(await movesOfDoc(payload, 'orders', order.id)).toHaveLength(0)
    } finally {
      await settings({ stockControlEnabled: true })
    }
  })

  it('невідвантажене замовлення скасовується без руху залишку; оплачене гостьове ні (В20)', async () => {
    const product = await newProduct()
    await stockUp(payload, product, warehouse, 2, 2000)
    const pending = () =>
      payload.create({
        collection: 'orders',
        user: admin,
        data: { items: [{ product, quantity: 1, price: 0 }], total: 0 } as never,
        depth: 0,
      })

    const free = await pending()
    orders.push(String(free.id))
    const cancelled = await setStatus(free, 'cancelled')
    expect(cancelled.status).toBe('cancelled')
    expect(await movesOfDoc(payload, 'orders', free.id)).toHaveLength(0)

    const paid = await pending()
    orders.push(String(paid.id))
    await payload.update({ collection: 'orders', id: paid.id, user: admin, data: { paidBani: 100 }, depth: 0 })
    const error = await rejection(setStatus(paid, 'cancelled'))
    expect(error).toBeInstanceOf(APIError)
    expect((error as APIError).status).toBe(409)
    expect(await qtyAt(payload, product, warehouse)).toBe(2)
  })

  it('оплачене замовлення не скасовується: статус і залишок незмінні', async () => {
    const product = await newProduct()
    await stockUp(payload, product, warehouse, 2, 2000)

    // Оплачене замовлення клієнта скасовується з поверненням оплати на аванс (В14), тож тут гостьове.
    const order = await adminOrder(product, 1, { paidGuest: true })

    const error = await rejection(setStatus(order, 'cancelled'))
    expect(error).toBeInstanceOf(APIError)
    expect((error as APIError).status).toBe(409)
    expect((error as Error).message).not.toMatch(/custom:/)

    expect((await payload.findByID({ collection: 'orders', id: order.id, depth: 0 })).status).toBe('shipped')
    expect(await qtyAt(payload, product, warehouse)).toBe(1)
    expect(await movesOfDoc(payload, 'orders', order.id)).toHaveLength(1)
  })

  it('закритий період блокує скасування', async () => {
    const product = await newProduct()
    await stockUp(payload, product, warehouse, 2, 2000)

    const order = await adminOrder(product, 1)
    await settings({ lockedUntil: new Date(Date.now() + 60_000).toISOString() })

    try {
      const error = await rejection(setStatus(order, 'cancelled'))
      expect(error).toBeInstanceOf(APIError)
      expect((error as APIError).status).toBe(409)
      expect((await payload.findByID({ collection: 'orders', id: order.id, depth: 0 })).status).toBe('shipped')
      expect(await qtyAt(payload, product, warehouse)).toBe(1)
    } finally {
      await settings({ lockedUntil: null })
    }
  })

  it('проведене замовлення не видаляється, непроведене видаляється', async () => {
    const product = await newProduct()
    await stockUp(payload, product, warehouse, 2, 2000)

    const posted = await adminOrder(product, 1)
    const error = await rejection(payload.delete({ collection: 'orders', id: posted.id, user: admin }))
    expect(error).toBeInstanceOf(APIError)
    expect((error as APIError).status).toBe(409)
    expect(await payload.findByID({ collection: 'orders', id: posted.id, depth: 0 })).toBeTruthy()

    // Скасоване проведене замовлення теж лишається в історії.
    await setStatus(posted, 'cancelled')
    expect(await rejection(payload.delete({ collection: 'orders', id: posted.id, user: admin }))).toBeInstanceOf(APIError)

    await settings({ stockControlEnabled: false })
    try {
      const unposted = await adminOrder(product, 1)
      await payload.delete({ collection: 'orders', id: unposted.id, user: admin })
      expect(await payload.count({ collection: 'orders', where: { id: { equals: unposted.id } } })).toEqual({ totalDocs: 0 })
    } finally {
      await settings({ stockControlEnabled: true })
    }
  })

  describe('R5: скасування й видалення знімають резерв (В23)', () => {
    /** Зарезервовано в кеші залишків на тестовому складі. */
    const reservedAt = async (product: string) =>
      (
        await payload.find({
          collection: 'stock-balances',
          where: { product: { equals: product }, warehouse: { equals: warehouse } },
          depth: 0,
        })
      ).docs[0]?.reserved ?? 0

    const balancesOf = async (product: string) =>
      (
        await payload.find({ collection: 'stock-balances', where: { product: { equals: product } }, depth: 0, pagination: false })
      ).docs.map(({ warehouse: wh, qty, reserved }) => ({ warehouse: idOf(wh), qty, reserved }))

    /** Замовлення з адмінки до відвантаження: `pending` з резервом або `backorder` при нестачі. */
    const pendingOrder = async (product: string, quantity: number): Promise<Order> => {
      const order = await payload.create({
        collection: 'orders',
        user: admin,
        data: { items: [{ product, quantity, price: 0 }], total: 0 } as never,
        depth: 0,
      })
      orders.push(String(order.id))
      return order
    }

    it('скасування pending повертає доступне, і нове замовлення його резервує', async () => {
      const product = await newProduct()
      await stockUp(payload, product, warehouse, 2, 2000)

      const order = await pendingOrder(product, 2)
      expect(order.status).toBe('pending')
      expect(await reservedAt(product)).toBe(2)

      const cancelled = await setStatus(order, 'cancelled')
      expect(cancelled.status).toBe('cancelled')
      expect(cancelled.accounting?.reservedItems ?? []).toEqual([])
      expect(cancelled.accounting?.reservedAt ?? null).toBeNull()
      expect(await reservedAt(product)).toBe(0)
      expect(await qtyAt(payload, product, warehouse)).toBe(2)
      expect(await movesOfDoc(payload, 'orders', order.id)).toHaveLength(0)

      const next = await pendingOrder(product, 2)
      expect(next.status).toBe('pending')
      expect(await reservedAt(product)).toBe(2)
    })

    it('скасування backorder не змінює stock-balances', async () => {
      const product = await newProduct()
      await stockUp(payload, product, warehouse, 1, 1000)

      const order = await pendingOrder(product, 3)
      expect(order.status).toBe('backorder')
      const before = await balancesOf(product)

      const cancelled = await setStatus(order, 'cancelled')
      expect(cancelled.status).toBe('cancelled')
      expect(await balancesOf(product)).toEqual(before)
      expect(await costOf(payload, product)).toEqual({ qty: 1, valueBani: 1000 })
    })

    it('видалення pending знімає резерв', async () => {
      const product = await newProduct()
      await stockUp(payload, product, warehouse, 2, 2000)

      const order = await pendingOrder(product, 1)
      expect(await reservedAt(product)).toBe(1)

      await payload.delete({ collection: 'orders', id: order.id, user: admin })
      expect(await payload.count({ collection: 'orders', where: { id: { equals: order.id } } })).toEqual({ totalDocs: 0 })
      expect(await reservedAt(product)).toBe(0)
      expect(await qtyAt(payload, product, warehouse)).toBe(2)
    })

    it('відхилене скасування (оплачене гостьове) резерв не знімає', async () => {
      const product = await newProduct()
      await stockUp(payload, product, warehouse, 2, 2000)

      const order = await pendingOrder(product, 1)
      await payload.update({ collection: 'orders', id: order.id, user: admin, data: { paidBani: 100 }, depth: 0 })

      const error = await rejection(setStatus(order, 'cancelled'))
      expect(error).toBeInstanceOf(APIError)
      expect((error as APIError).status).toBe(409)

      const still = await payload.findByID({ collection: 'orders', id: order.id, depth: 0 })
      expect(still.status).toBe('pending')
      expect(still.accounting?.reservedItems).toHaveLength(1)
      expect(await reservedAt(product)).toBe(1)
    })
  })
})
