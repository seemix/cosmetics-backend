import { createLocalReq, getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { shipExistingOrder, shipNewOrder, shipPreview, type ShipOptions } from '@/collections/Orders/endpoints/shipOrder'
import { SHIP_CREDIT_CONTEXT_KEY } from '@/collections/Orders/hooks/guardOrderSettlement'
import config from '@/payload.config'
import type { Order, User } from '@/payload-types'

import { TestData } from './helpers/fixtures'
import { silenceSideEffects } from './helpers/orderCall'
import { type AuthUser, cleanupStock, createAdmin, deleteDocumentsDirectly, qtyAt, stockUp } from './helpers/stock'

let payload: Payload
let data: TestData
let admin: AuthUser
let manager: AuthUser
let brand: string
let warehouse: string
let account: string
let inactiveAccount: string
let previousSettings: Record<string, unknown>

const tag = `OSHIP-${Date.now()}`
const products: string[] = []
const customers: string[] = []
const accounts: string[] = []

const idOf = (value: unknown) => String(typeof value === 'object' && value ? (value as { id: unknown }).id : value)

/** Товар по 100 лей (10 000 бань) з залишком 10 шт. на тестовому складі. */
const newProduct = async () => {
  const id = String((await data.product({ brand, retailPrice: 100 })).id)
  products.push(id)
  await stockUp(payload, id, warehouse, 10, 10 * 5000)
  return id
}

const newCustomer = async () => {
  const id = String((await data.user()).id)
  customers.push(id)
  return id
}

type Body = Record<string, unknown> & { ship?: ShipOptions }

/** Викликає ендпоінт так, як його викликає форма: дані документа й `ship` у `_payload`. */
const call = async (user: User | AuthUser | null, body: Body, id?: string) => {
  const req = await createLocalReq({ user: user ? ({ ...user, collection: 'users' } as User) : undefined }, payload)
  req.data = body
  if (id) req.routeParams = { id }
  const response = await (id ? shipExistingOrder : shipNewOrder).handler(req)
  return { status: response.status, body: (await response.json()) as { doc?: Order; message?: string; errors?: unknown[] } }
}

const preview = async (user: User | AuthUser | null, customer?: string) => {
  const req = await createLocalReq({ user: user ? ({ ...user, collection: 'users' } as User) : undefined }, payload)
  req.query = customer ? { customer } : {}
  const response = await shipPreview.handler(req)
  return { status: response.status, body: (await response.json()) as { advanceBani?: number } }
}

/** Замовлення з бази без перевірки доступу (облікові поля). */
const load = (id: string) => payload.findByID({ collection: 'orders', id, depth: 0, overrideAccess: true })

const ordersOf = async (product: string) =>
  (await payload.count({ collection: 'orders', where: { 'items.product': { equals: product } } })).totalDocs

const receiptsOf = async (order: string) =>
  (await payload.count({ collection: 'cash-operations', where: { order: { equals: order } } })).totalDocs

/** Неоплачене замовлення в `pending` з адмінки. */
const pendingOrder = async (product: string, quantity: number, customer?: string) =>
  String(
    (
      await payload.create({
        collection: 'orders',
        data: { items: [{ product, quantity }], ...(customer ? { customer } : {}) } as never,
        user: admin,
        overrideAccess: false,
        depth: 0,
      })
    ).id,
  )

/** Аванс клієнта: проведене надходження без замовлення. */
const deposit = async (customer: string, amountBani: number) => {
  const as = { user: admin, overrideAccess: false } as const
  const draft = await payload.create({
    collection: 'cash-operations',
    data: { status: 'draft', operationDate: new Date().toISOString(), type: 'customer_receipt', account, amountBani, customer },
    ...as,
  })
  await payload.update({ collection: 'cash-operations', id: draft.id, data: { status: 'posted' }, ...as })
}

const pay = (amountBani: number, account_ = account) => ({ payment: { account: account_, amountBani } })

describe('P5 (В24): проведення з оплатою або в кредит', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    data = new TestData(payload)
    silenceSideEffects(payload)
    admin = await createAdmin(payload, data)
    manager = {
      ...(await payload.update({ collection: 'users', id: (await data.user()).id, data: { roles: ['manager'] } })),
      collection: 'users',
    } as AuthUser
    brand = String((await data.brand()).id)
    warehouse = String((await payload.create({ collection: 'warehouses', data: { name: tag, code: tag } })).id)

    for (const [code, isActive] of [['a', true], ['i', false]] as const) {
      const doc = await payload.create({
        collection: 'cash-accounts',
        data: { name: `${tag}-${code}`, code: `${tag}-${code}`, kind: 'cash', isActive },
      })
      accounts.push(String(doc.id))
    }
    ;[account, inactiveAccount] = accounts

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

  beforeEach(() => {
    vi.mocked(payload.sendEmail).mockClear()
  })

  afterAll(async () => {
    await payload.updateGlobal({ slug: 'accounting-settings', data: { stockControlEnabled: previousSettings.stockControlEnabled } as never })
    await payload.updateGlobal({ slug: 'accounting-settings', data: previousSettings as never }).catch(() => {})
    const operations = await payload.find({ collection: 'cash-operations', where: { account: { in: accounts } }, pagination: false, depth: 0 })
    await deleteDocumentsDirectly(payload, 'cash-operations', operations.docs.map((doc) => doc.id))
    await payload.delete({ collection: 'cash-moves', where: { account: { in: accounts } } })
    await deleteDocumentsDirectly(payload, 'cash-accounts', accounts)
    await payload.delete({ collection: 'customer-moves', where: { customer: { in: customers } } })
    await payload.delete({ collection: 'customer-balances', where: { customer: { in: customers } } })
    const orders = await payload.find({ collection: 'orders', where: { 'items.product': { in: products } }, pagination: false, depth: 0 })
    await deleteDocumentsDirectly(payload, 'orders', orders.docs.map((doc) => doc.id))
    await cleanupStock(payload, products, [warehouse])
    await data.cleanup()
    vi.restoreAllMocks()
  })

  it('нове гостьове замовлення з повною оплатою за один запит: створене, оплачене й проведене', async () => {
    const product = await newProduct()
    const response = await call(admin, {
      items: [{ product, quantity: 2 }],
      shippingAddress: { email: 'buyer@example.test' },
      ship: pay(20000),
    })

    expect(response.status).toBe(201)
    expect(response.body.message).toContain(response.body.doc?.orderNumber)
    const order = await load(String(response.body.doc?.id))
    expect(order).toMatchObject({ status: 'shipped', paidBani: 20000, paymentState: 'paid' })
    expect(order.accounting?.stockPostedAt).toBeTruthy()
    expect(order.accounting?.creditBani ?? null).toBeNull()
    expect(await qtyAt(payload, product, warehouse)).toBe(8)
    expect(await receiptsOf(String(order.id))).toBe(1)
    // Одне сповіщення про створення, хоча замовлення збережене тричі (create, оплата, відвантаження).
    expect(payload.sendEmail).toHaveBeenCalledTimes(1)
  })

  it('правки й проведення наявного замовлення за один запит', async () => {
    const product = await newProduct()
    const customer = await newCustomer()
    const id = await pendingOrder(product, 1, customer)
    const original = await load(id)

    const response = await call(
      admin,
      { ...original, items: [{ product, quantity: 3 }], comment: 'edited', status: 'shipped', ship: { ...pay(10000), credit: true } },
      id,
    )

    expect(response.status).toBe(200)
    const order = await load(id)
    expect(order).toMatchObject({ status: 'shipped', total: 300, comment: 'edited', paidBani: 10000, paymentState: 'partial' })
    expect(order.accounting).toMatchObject({ revenueBani: 30000, creditBani: 20000 })
    expect(await qtyAt(payload, product, warehouse)).toBe(7)
    expect(response.body.doc).toMatchObject({ id, status: 'shipped' })
  })

  it('аванс клієнта й оплата покривають суму: проведення без кредиту', async () => {
    const product = await newProduct()
    const customer = await newCustomer()
    await deposit(customer, 5000)
    expect((await preview(admin, customer)).body.advanceBani).toBe(5000)

    const response = await call(admin, { items: [{ product, quantity: 1 }], customer, ship: pay(5000) })

    expect(response.status).toBe(201)
    const order = await load(String(response.body.doc?.id))
    expect(order).toMatchObject({ status: 'shipped', paidBani: 10000, paymentState: 'paid' })
    expect(order.accounting?.creditBani ?? null).toBeNull()
    expect((await preview(admin, customer)).body.advanceBani).toBe(0)
  })

  it('частина оплатою, решта в кредит: кредит фіксується в замовленні, залишок стає боргом', async () => {
    const product = await newProduct()
    const customer = await newCustomer()
    const before = Date.now()

    const response = await call(admin, { items: [{ product, quantity: 2 }], customer, ship: { ...pay(5000), credit: true } })

    expect(response.status).toBe(201)
    const order = await load(String(response.body.doc?.id))
    expect(order).toMatchObject({ status: 'shipped', paidBani: 5000, paymentState: 'partial' })
    expect(order.accounting?.creditBani).toBe(15000)
    expect(idOf(order.accounting?.creditApprovedBy)).toBe(String(admin.id))
    expect(new Date(String(order.accounting?.creditApprovedAt)).getTime()).toBeGreaterThanOrEqual(before - 1000)
    const balance = await payload.find({ collection: 'customer-balances', where: { customer: { equals: customer } }, depth: 0 })
    expect(balance.docs[0]).toMatchObject({ balanceBani: 0, debtBani: 15000 })
  })

  it('кредит без оплати: увесь залишок', async () => {
    const product = await newProduct()
    const customer = await newCustomer()
    const id = await pendingOrder(product, 1, customer)

    expect((await call(admin, { ship: { credit: true } }, id)).status).toBe(200)
    expect((await load(id)).accounting).toMatchObject({ creditBani: 10000 })
  })

  it('гість з залишком — 409 навіть з кредитом; гість з повною оплатою — проведено', async () => {
    const product = await newProduct()
    const id = await pendingOrder(product, 1)

    const refused = await call(admin, { ship: { ...pay(4000), credit: true } }, id)
    expect(refused.status).toBe(409)
    expect(refused.body.message).toContain('60')
    expect(await load(id)).toMatchObject({ status: 'pending', paidBani: 0 })
    expect(await receiptsOf(id)).toBe(0)

    expect((await call(admin, { ship: pay(10000) }, id)).status).toBe(200)
    expect(await load(id)).toMatchObject({ status: 'shipped', paymentState: 'paid' })
  })

  it('без вибору — 409 і нічого не змінилось: нове замовлення не створене, правки не збережені', async () => {
    const product = await newProduct()
    const customer = await newCustomer()

    const created = await call(admin, { items: [{ product, quantity: 1 }], customer })
    expect(created.status).toBe(409)
    expect(created.body.message).toContain('100')
    expect(await ordersOf(product)).toBe(0)
    expect(await qtyAt(payload, product, warehouse)).toBe(10)
    expect(payload.sendEmail).not.toHaveBeenCalled()

    const id = await pendingOrder(product, 1, customer)
    const edited = await call(admin, { items: [{ product, quantity: 4 }], comment: 'lost' }, id)
    expect(edited.status).toBe(409)
    const order = await load(id)
    expect(order).toMatchObject({ status: 'pending', total: 100 })
    expect(order.comment ?? null).toBeNull()
    expect(order.accounting?.reservedItems?.map((line) => line.qty)).toEqual([1])
  })

  it('звичайне збереження в shipped із залишком — 409 з підказкою про «Зберегти і провести» (P6)', async () => {
    const product = await newProduct()
    const customer = await newCustomer()
    const id = await pendingOrder(product, 1, customer)
    const guest = await pendingOrder(product, 1)
    const hint = /Use the «Save and post» button/

    for (const order of [id, guest]) {
      const saved = payload.update({ collection: 'orders', id: order, data: { status: 'shipped' }, user: admin, overrideAccess: false, depth: 0 })
      await expect(saved).rejects.toThrow(hint)
      expect(await load(order)).toMatchObject({ status: 'pending' })
    }

    const viaEndpoint = await call(admin, {}, id)
    expect(viaEndpoint.status).toBe(409)
    expect(viaEndpoint.body.message).not.toMatch(hint)
  })

  it('manager відвантажує в кредит сам', async () => {
    const product = await newProduct()
    const customer = await newCustomer()
    const id = await pendingOrder(product, 1, customer)

    const response = await call(manager, { status: 'shipped', ship: { ...pay(3000), credit: true } }, id)

    expect(response.status).toBe(200)
    const order = await load(id)
    expect(order).toMatchObject({ status: 'shipped', paidBani: 3000 })
    expect(order.accounting?.creditBani).toBe(7000)
    expect(idOf(order.accounting?.creditApprovedBy)).toBe(String(manager.id))
    // Manager бачить поля кредиту у відповіді, собівартість і виручку ні.
    expect(response.body.doc?.accounting).toMatchObject({ creditBani: 7000 })
    expect(response.body.doc?.accounting?.revenueBani).toBeUndefined()
  })

  it('помилка оплати відкочує проведення й правки', async () => {
    const product = await newProduct()
    const customer = await newCustomer()
    const id = await pendingOrder(product, 1, customer)

    const inactive = await call(admin, { items: [{ product, quantity: 2 }], ship: { ...pay(5000, inactiveAccount), credit: true } }, id)
    expect(inactive.status).toBeGreaterThanOrEqual(400)

    const overpaid = await call(admin, { items: [{ product, quantity: 2 }], ship: pay(30000) }, id)
    expect(overpaid.status).toBe(409)

    const order = await load(id)
    expect(order).toMatchObject({ status: 'pending', total: 100, paidBani: 0 })
    expect(order.accounting?.stockPostedAt ?? null).toBeNull()
    expect(await receiptsOf(id)).toBe(0)
    expect(await qtyAt(payload, product, warehouse)).toBe(10)
  })

  it('звичайне збереження в shipped з залишком відхиляється, з дозволом кредиту в контексті проходить', async () => {
    const product = await newProduct()
    const customer = await newCustomer()
    const id = await pendingOrder(product, 1, customer)
    const shipAs = (context?: Record<string, unknown>) =>
      payload.update({ collection: 'orders', id, data: { status: 'shipped' }, user: admin, overrideAccess: false, context })

    await expect(shipAs()).rejects.toMatchObject({ status: 409 })
    await expect(
      payload.create({
        collection: 'orders',
        data: { items: [{ product, quantity: 1 }], customer, status: 'shipped' } as never,
        user: admin,
        overrideAccess: false,
      }),
    ).rejects.toMatchObject({ status: 409 })
    expect(await load(id)).toMatchObject({ status: 'pending' })

    await shipAs({ [SHIP_CREDIT_CONTEXT_KEY]: true })
    expect((await load(id)).accounting).toMatchObject({ creditBani: 10000 })
  })

  it('поля кредиту з тіла запиту ігноруються', async () => {
    const product = await newProduct()
    const customer = await newCustomer()

    const response = await call(admin, {
      items: [{ product, quantity: 1 }],
      customer,
      accounting: { creditBani: 1 },
      ship: pay(10000),
    })

    expect(response.status).toBe(201)
    expect((await load(String(response.body.doc?.id))).accounting?.creditBani ?? null).toBeNull()
  })

  it('backorder, проведене й не облікове замовлення не проводяться', async () => {
    const product = await newProduct()

    const backorder = await call(admin, { items: [{ product, quantity: 50 }], ship: pay(500000) })
    expect(backorder.status).toBe(409)
    expect(await ordersOf(product)).toBe(0)

    const id = await pendingOrder(product, 1)
    expect((await call(admin, { ship: pay(10000) }, id)).status).toBe(200)
    expect((await call(admin, { ship: { credit: true } }, id)).status).toBe(409)
  })

  it('ролі: customer і гість отримують 403', async () => {
    const product = await newProduct()
    const customer = await payload.findByID({ collection: 'users', id: await newCustomer() })

    expect((await call(customer, { items: [{ product, quantity: 1 }], ship: pay(10000) })).status).toBe(403)
    expect((await call(null, { items: [{ product, quantity: 1 }], ship: pay(10000) })).status).toBe(403)
    expect((await preview(customer, String(customer.id))).status).toBe(403)
    expect((await preview(manager)).body).toEqual({ advanceBani: 0 })
    expect(await ordersOf(product)).toBe(0)
  })

  it('неправильний ship: 400', async () => {
    const product = await newProduct()
    const response = await call(admin, { items: [{ product, quantity: 1 }], ship: { payment: { account, amountBani: 1.5 } } as never })

    expect(response.status).toBe(400)
    expect(await ordersOf(product)).toBe(0)
  })
})
