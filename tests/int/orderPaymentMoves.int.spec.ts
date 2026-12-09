import { createLocalReq, getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { getOrderPayments, type OrderPaymentRow } from '@/collections/Orders/endpoints/getOrderPayments'
import config from '@/payload.config'
import type { User } from '@/payload-types'

import { TestData } from './helpers/fixtures'
import { insertOrder } from './helpers/salary'
import { type AuthUser, createAdmin, deleteDocumentsDirectly } from './helpers/stock'

let payload: Payload
let data: TestData
let admin: AuthUser
let manager: User
let customer: User
let account: string

const tag = `OPAY-${Date.now()}`
const orders: string[] = []
const customers: string[] = []
const operations: Array<number | string> = []

const newOrder = async (revenueBani: number) => {
  const buyer = String((await data.user()).id)
  customers.push(buyer)
  const order = await insertOrder(payload, { customer: buyer, revenueBani, stockPostedAt: new Date() })
  orders.push(order)
  return order
}

/** Проведене надходження по замовленню від імені `user`. */
const receipt = async (user: User | AuthUser, order: string, amountBani: number) => {
  const as = { user: { ...user, collection: 'users' } as User, overrideAccess: false } as const
  const draft = await payload.create({
    collection: 'cash-operations',
    data: { status: 'draft', operationDate: '2026-10-25T00:00:00.000Z', type: 'customer_receipt', account, amountBani, order },
    ...as,
  })
  operations.push(draft.id)
  return payload.update({ collection: 'cash-operations', id: draft.id, data: { status: 'posted' }, ...as })
}

const call = async (user: User | AuthUser | null, order: string) => {
  const req = await createLocalReq({ user: user ? ({ ...user, collection: 'users' } as User) : undefined }, payload)
  req.routeParams = { id: order }
  return getOrderPayments.handler(req)
}

const rowsFor = async (user: User | AuthUser, order: string) => {
  const response = await call(user, order)
  expect(response.status).toBe(200)
  return ((await response.json()) as { rows: OrderPaymentRow[] }).rows
}

describe('P4: рухи оплати в замовленні', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    data = new TestData(payload)
    admin = await createAdmin(payload, data)
    manager = await payload.update({ collection: 'users', id: (await data.user()).id, data: { roles: ['manager'] } })
    customer = await data.user()
    const doc = await payload.create({ collection: 'cash-accounts', data: { name: tag, code: tag, kind: 'cash' } })
    account = String(doc.id)
  })

  afterAll(async () => {
    await deleteDocumentsDirectly(payload, 'cash-operations', operations)
    await payload.delete({ collection: 'customer-moves', where: { customer: { in: customers } } })
    await payload.delete({ collection: 'customer-balances', where: { customer: { in: customers } } })
    await deleteDocumentsDirectly(payload, 'orders', orders)
    await payload.delete({ collection: 'cash-moves', where: { account: { equals: account } } })
    await payload.delete({ collection: 'cash-accounts', where: { id: { equals: account } } })
    await data.cleanup()
  })

  it('admin і manager отримують рядки замовлення; manager має посилання лише на свою операцію', async () => {
    const order = await newOrder(5000)
    const byAdmin = await receipt(admin, order, 2000)
    const byManager = await receipt(manager, order, 1000)
    await receipt(admin, await newOrder(700), 700)

    const forAdmin = await rowsFor(admin, order)
    // Рух самого надходження на аванс має orderDeltaBani = 0 і в таблицю не входить.
    expect(forAdmin.map((row) => [row.kind, row.orderDeltaBani, row.docNumber, row.linkable])).toEqual([
      ['allocation', 2000, byAdmin.number, true],
      ['allocation', 1000, byManager.number, true],
    ])
    expect(forAdmin[0]).toMatchObject({ docCollection: 'cash-operations', docId: String(byAdmin.id) })

    const forManager = await rowsFor(manager, order)
    expect(forManager.map((row) => [row.docNumber, row.linkable])).toEqual([
      [byAdmin.number, false],
      [byManager.number, true],
    ])
  })

  it('сторно показується окремим рядком', async () => {
    const order = await newOrder(3000)
    const operation = await receipt(admin, order, 3000)
    await payload.update({
      collection: 'cash-operations',
      id: operation.id,
      data: { status: 'reversed', reversalReason: 'entered by mistake' },
      user: admin,
      overrideAccess: false,
    })

    expect((await rowsFor(admin, order)).map((row) => [row.kind, row.orderDeltaBani])).toEqual([
      ['allocation', 3000],
      ['reversal', -3000],
    ])
  })

  it('замовлення без оплат дає порожній список', async () => {
    expect(await rowsFor(manager, await newOrder(100))).toEqual([])
  })

  it('customer і гість отримують 403', async () => {
    const order = await newOrder(100)

    expect((await call(customer, order)).status).toBe(403)
    expect((await call(null, order)).status).toBe(403)
  })

  it('неіснуюче замовлення: 404', async () => {
    expect((await call(admin, '000000000000000000000000')).status).toBe(404)
  })
})
