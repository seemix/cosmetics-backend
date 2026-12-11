import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { getMyOrders } from '@/collections/Orders/endpoints/getMyOrders'
import config from '@/payload.config'

import { makeRequest, TestData } from './helpers/fixtures'
import { silenceSideEffects } from './helpers/orderCall'
import { shipOrder } from './helpers/ship'
import { cleanupStock, deleteDocumentsDirectly, stockUp, type AuthUser } from './helpers/stock'

/** N7 (В28): відправлення й номер декларації в замовленні. */

let payload: Payload
let data: TestData
let manager: AuthUser
let customer: AuthUser
let productId: string
let warehouseId: string
let previousSettings: Record<string, unknown>

const tag = `TTN-${Date.now()}`
const orders: string[] = []
const TTN = 'SHMD7952188063'
const OTHER_TTN = 'SHMD0000000001'

const idOf = (value: unknown) => String(typeof value === 'object' && value ? (value as { id: unknown }).id : value)

const makeUser = async (roles: Array<'manager' | 'customer'>): Promise<AuthUser> => {
  const user = await data.user()
  const updated = await payload.update({ collection: 'users', id: user.id, data: { roles, _verified: true } as never })
  return { ...updated, collection: 'users' } as AuthUser
}

const createOrder = async (extra: Record<string, unknown> = {}) => {
  const order = await payload.create({
    collection: 'orders',
    user: manager,
    overrideAccess: false,
    data: { items: [{ product: productId, quantity: 1, price: 0 }], total: 0, customer: customer.id, warehouse: warehouseId, ...extra } as never,
    depth: 0,
  })
  orders.push(String(order.id))
  return order
}

const shippedOrder = async () => {
  const order = await createOrder()
  await shipOrder(payload, order.id)
  return stored(order.id)
}

const stored = (id: string | number) => payload.findByID({ collection: 'orders', id, depth: 0 })

const updateAs = (user: AuthUser, id: string | number, body: Record<string, unknown>) =>
  payload.update({ collection: 'orders', id, user, overrideAccess: false, data: body as never, depth: 0 })

describe('N7: відправлення й ТТН у замовленні', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    data = new TestData(payload)
    silenceSideEffects(payload)

    manager = await makeUser(['manager'])
    customer = await makeUser(['customer'])
    productId = String((await data.product({ brand: String((await data.brand()).id), retailPrice: 100 })).id)
    const warehouse = await payload.create({ collection: 'warehouses', data: { name: `${tag} wh`, code: tag } })
    warehouseId = String(warehouse.id)
    await stockUp(payload, productId, warehouseId, 100, 100000)

    const before = await payload.findGlobal({ slug: 'accounting-settings', depth: 0 })
    previousSettings = {
      stockControlEnabled: before.stockControlEnabled ?? false,
      defaultAdminWarehouse: before.defaultAdminWarehouse ? idOf(before.defaultAdminWarehouse) : null,
    }
    await payload.updateGlobal({
      slug: 'accounting-settings',
      data: { stockControlEnabled: true, defaultAdminWarehouse: warehouseId } as never,
    })
  })

  afterAll(async () => {
    await payload.updateGlobal({ slug: 'accounting-settings', data: previousSettings as never }).catch(() => {})
    await payload.delete({ collection: 'customer-moves', where: { customer: { equals: customer.id } } })
    await payload.delete({ collection: 'customer-balances', where: { customer: { equals: customer.id } } })
    await deleteDocumentsDirectly(payload, 'orders', orders)
    await cleanupStock(payload, [productId], [warehouseId])
    await data.cleanup()
    vi.restoreAllMocks()
  })

  it('manager зберігає ТТН на shipped-замовленні; решта замовлення не змінюється', async () => {
    const before = await shippedOrder()
    expect(before.status).toBe('shipped')

    await updateAs(manager, before.id, { shipment: { ttn: ' shmd 7952 188063 ' } })

    const after = await stored(before.id)
    expect(after.shipment).toMatchObject({ ttn: TTN, carrier: 'novapost', createdVia: 'manual' })
    expect(after.status).toBe('shipped')
    expect(after.total).toBe(before.total)
    expect(after.paymentState).toBe(before.paymentState)
    expect(after.paidBani).toBe(before.paidBani)
    expect(after.accounting).toEqual(before.accounting)
  })

  it('manager надсилає весь документ, як адмінка: ТТН зберігається', async () => {
    const order = await shippedOrder()
    const document = await payload.findByID({ collection: 'orders', id: order.id, depth: 0, user: manager, overrideAccess: false })

    await updateAs(manager, order.id, { ...document, shipment: { ...document.shipment, ttn: TTN } })

    expect((await stored(order.id)).shipment?.ttn).toBe(TTN)
  })

  it('виняток лише для shipment: інші поля shipped-замовлення manager не змінює', async () => {
    const order = await shippedOrder()

    await expect(updateAs(manager, order.id, { shipment: { ttn: TTN }, comment: 'x' })).rejects.toMatchObject({ status: 403 })
    expect((await stored(order.id)).shipment?.ttn ?? null).toBeNull()
  })

  it('службові поля shipment з тіла запиту ігноруються', async () => {
    const order = await createOrder()

    await updateAs(manager, order.id, {
      shipment: { ttn: TTN, statusCode: '9', statusText: 'spoofed', ttnRef: 'spoofed', codAmount: 500, createdVia: 'api' },
    })

    const { shipment } = await stored(order.id)
    expect(shipment).toMatchObject({ ttn: TTN, createdVia: 'manual' })
    expect(shipment?.statusCode ?? null).toBeNull()
    expect(shipment?.statusText ?? null).toBeNull()
    expect(shipment?.ttnRef ?? null).toBeNull()
    expect(shipment?.codAmount ?? null).toBeNull()
  })

  it('новий або стертий номер скидає статус попереднього; той самий номер статус лишає', async () => {
    const order = await createOrder({ shipment: { ttn: TTN } })
    const setStatus = () =>
      payload.update({
        collection: 'orders',
        id: order.id,
        data: { shipment: { statusCode: '5', statusText: 'În drum', statusUpdatedAt: new Date().toISOString() } },
      })

    await setStatus()
    await updateAs(manager, order.id, { shipment: { ttn: TTN }, comment: 'same number' })
    expect((await stored(order.id)).shipment).toMatchObject({ ttn: TTN, statusCode: '5', statusText: 'În drum' })

    await updateAs(manager, order.id, { shipment: { ttn: OTHER_TTN } })
    const changed = (await stored(order.id)).shipment
    expect(changed?.ttn).toBe(OTHER_TTN)
    expect(changed?.statusText ?? null).toBeNull()
    expect(changed?.statusUpdatedAt ?? null).toBeNull()

    await setStatus()
    await updateAs(manager, order.id, { shipment: { ttn: '' } })
    const removed = (await stored(order.id)).shipment
    expect(removed?.ttn ?? null).toBeNull()
    expect(removed?.carrier ?? null).toBeNull()
    expect(removed?.statusCode ?? null).toBeNull()
  })

  it.each(['SHMD795218806', 'SHMD79521880630', '12345678901234', 'ШМД7952188063'])(
    'невалідний номер %s — 400',
    async (ttn) => {
      const order = await createOrder()
      await expect(updateAs(manager, order.id, { shipment: { ttn } })).rejects.toMatchObject({ status: 400 })
      expect((await stored(order.id)).shipment?.ttn ?? null).toBeNull()
    },
  )

  it('customer не може змінити ТТН', async () => {
    const order = await createOrder({ shipment: { ttn: TTN } })

    await expect(updateAs(customer, order.id, { shipment: { ttn: OTHER_TTN } })).rejects.toMatchObject({ status: 403 })
    expect((await stored(order.id)).shipment?.ttn).toBe(TTN)
  })

  it('GET /orders/my віддає власнику лише ttn і statusText', async () => {
    const order = await createOrder({ shipment: { ttn: TTN } })
    await payload.update({ collection: 'orders', id: order.id, data: { shipment: { statusText: 'În drum', ttnRef: 'internal' } } })

    const response = (await getMyOrders.handler({ ...makeRequest(payload, { user: customer }), query: {} } as never)) as Response
    const body = (await response.json()) as { docs: Array<{ id: string; shipment: unknown }> }

    expect(body.docs.find((doc) => String(doc.id) === String(order.id))?.shipment).toEqual({ ttn: TTN, statusText: 'În drum' })
  })

  it('власник не бачить службових полів відправлення через REST-доступ', async () => {
    const order = await createOrder({ shipment: { ttn: TTN } })

    const own = await payload.findByID({ collection: 'orders', id: order.id, depth: 0, user: customer, overrideAccess: false })

    expect(own.shipment?.ttn).toBe(TTN)
    expect(own.shipment).not.toHaveProperty('createdVia')
  })
})
