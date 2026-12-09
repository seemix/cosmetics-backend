import { commitTransaction, createLocalReq, getPayload, initTransaction, killTransaction, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { checkStockCache } from '@/endpoints/stockCacheCheck'
import { up } from '@/migrations/20261209_100000_remove_paid_status'
import config from '@/payload.config'

import { TestData } from './helpers/fixtures'
import { silenceSideEffects } from './helpers/orderCall'
import { cleanupStock, createAdmin, deleteDocumentsDirectly, stockUp, type AuthUser } from './helpers/stock'

let payload: Payload
let data: TestData
let admin: AuthUser
let product: string
let warehouse: string
let previousSettings: Record<string, unknown>

const tag = `MPAID-${Date.now()}`
const products: string[] = []
const warehouses: string[] = []
const orders: string[] = []

const idOf = (value: unknown) => String(typeof value === 'object' && value ? (value as { id: unknown }).id : value)
const oid = (id: string) => new payload.db.collections.orders.base.Types.ObjectId(id)
const rawOrders = () => payload.db.collections.orders.collection
const rawOrder = (id: string) => rawOrders().findOne({ _id: oid(id) })
const reservedQty = async () =>
  (await payload.db.collections['stock-balances'].collection.findOne({ product: oid(product), warehouse: oid(warehouse) }))
    ?.reserved

/** Міграція так, як її запускає Payload: `req` з відкритою транзакцією і її сесія. */
const runMigration = async () => {
  const req = await createLocalReq({}, payload)
  await initTransaction(req)
  try {
    const session = payload.db.sessions?.[(await req.transactionID) as string]
    await up({ payload, req, session } as never)
    await commitTransaction(req)
  } catch (error) {
    await killTransaction(req)
    throw error
  }
}

/** Облікове замовлення з резервом (В23); статус і оплата виставляються напряму, як у даних до В24. */
const reservedOrder = async (quantity: number, raw: Record<string, unknown>) => {
  const order = await payload.create({
    collection: 'orders',
    data: { items: [{ product, quantity, price: 100 }], total: quantity * 100, warehouse } as never,
    depth: 0,
  })
  const id = String(order.id)
  orders.push(id)
  await rawOrders().updateOne({ _id: oid(id) }, { $set: raw })
  return id
}

describe('P1, В24: статус paid прибрано', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    data = new TestData(payload)
    silenceSideEffects(payload)
    admin = await createAdmin(payload, data)

    product = String((await data.product({ brand: String((await data.brand()).id), retailPrice: 100 })).id)
    products.push(product)
    const doc = await payload.create({ collection: 'warehouses', data: { name: tag, code: tag } })
    warehouse = String(doc.id)
    warehouses.push(warehouse)
    await stockUp(payload, product, warehouse, 10, 1000)

    const before = await payload.findGlobal({ slug: 'accounting-settings', depth: 0 })
    previousSettings = {
      stockControlEnabled: before.stockControlEnabled ?? false,
      defaultAdminWarehouse: before.defaultAdminWarehouse ? idOf(before.defaultAdminWarehouse) : null,
    }
    await payload.updateGlobal({
      slug: 'accounting-settings',
      data: { stockControlEnabled: true, defaultAdminWarehouse: warehouse } as never,
    })
  })

  afterAll(async () => {
    await payload.updateGlobal({ slug: 'accounting-settings', data: previousSettings as never }).catch(() => {})
    await deleteDocumentsDirectly(payload, 'orders', orders)
    await cleanupStock(payload, products, warehouses)
    await data.cleanup()
    vi.restoreAllMocks()
  })

  it('міграція переводить paid у pending, резерв і стан оплати не змінюються; повторний запуск нічого не робить', async () => {
    const paid = await reservedOrder(3, { status: 'paid', paidBani: 30000, paymentState: 'paid' })
    const partial = await reservedOrder(2, { status: 'paid', paidBani: 5000, paymentState: 'partial' })
    // Інші статуси міграція не чіпає (без резерву, щоб не зачепити кеш).
    const { insertedId } = await rawOrders().insertOne({ orderNumber: `${tag}-shipped`, status: 'shipped', createdAt: new Date() })
    const shipped = String(insertedId)
    orders.push(shipped)

    const before = { paid: await rawOrder(paid), partial: await rawOrder(partial) }
    expect(before.paid?.accounting.reservedItems).toEqual([expect.objectContaining({ product: oid(product), qty: 3 })])
    const reservedBefore = await reservedQty()

    await runMigration()

    for (const [id, prev] of [
      [paid, before.paid],
      [partial, before.partial],
    ] as const) {
      const after = await rawOrder(id)
      expect(after?.status).toBe('pending')
      expect(after?.accounting.reservedItems).toEqual(prev?.accounting.reservedItems)
      expect(after?.accounting.reservedAt).toEqual(prev?.accounting.reservedAt)
      expect(after?.paidBani).toBe(prev?.paidBani)
      expect(after?.paymentState).toBe(prev?.paymentState)
    }
    expect((await rawOrder(shipped))?.status).toBe('shipped')
    expect(await reservedQty()).toBe(reservedBefore)

    // Кеш резерву збігається зі знімками: pending рахується, як раніше рахувався paid.
    const discrepancies = await checkStockCache(await createLocalReq({}, payload))
    expect(discrepancies.filter((item) => products.includes(item.product))).toEqual([])

    await runMigration()
    expect((await rawOrder(paid))?.status).toBe('pending')
    expect(await rawOrders().countDocuments({ _id: { $in: orders.map(oid) }, status: 'paid' })).toBe(0)
  })

  it('status = paid через API відхиляється валідацією select', async () => {
    const id = await reservedOrder(1, {})

    await expect(
      payload.update({ collection: 'orders', id, user: admin, overrideAccess: false, data: { status: 'paid' } as never }),
    ).rejects.toMatchObject({ status: 400 })
    await expect(
      payload.create({
        collection: 'orders',
        user: admin,
        overrideAccess: false,
        data: { items: [{ product, quantity: 1, price: 100 }], total: 100, warehouse, status: 'paid' } as never,
      }),
    ).rejects.toMatchObject({ status: 400 })

    expect((await rawOrder(id))?.status).toBe('pending')
  })
})
