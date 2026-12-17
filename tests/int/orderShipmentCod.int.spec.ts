import { initI18n } from '@payloadcms/translations'
import { getPayload, type Payload, type PayloadRequest } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { createCheckShipmentCodEndpoint } from '@/collections/Orders/endpoints/checkShipmentCod'
import config from '@/payload.config'
import { createNovaPostClient } from '@/services/novapost/client'

import { makeRequest, TestData } from './helpers/fixtures'
import { silenceSideEffects } from './helpers/orderCall'
import { shipOrder } from './helpers/ship'
import { cleanupStock, deleteDocumentsDirectly, stockUp, type AuthUser } from './helpers/stock'

/**
 * Перевірка накладеного платежу за ТТН (статуси 10/11). Мережі немає: `fetch` клієнта Nova Post підмінений,
 * ключ вигаданий; відповіді — у форматі прод-`GET /shipments` (2026-12-17).
 */

let payload: Payload
let data: TestData
let admin: AuthUser
let manager: AuthUser
let customer: AuthUser
let productId: string
let warehouseId: string
let previousSettings: Record<string, unknown>
let i18n: PayloadRequest['i18n']

const tag = `COD-${Date.now()}`
const orders: string[] = []
const TTN = 'SHMD1272689431'

const idOf = (value: unknown) => String(typeof value === 'object' && value ? (value as { id: unknown }).id : value)

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

type ShipmentOptions = { cod?: { amount: number; paymentStatus: string } | null; codes?: string[] }

/** Відповідь `GET /shipments` з послугами й історією статусів. */
const shipment = ({ cod = { amount: 740, paymentStatus: 'Paid' }, codes = ['1', '4', '5', '6', '101', '9'] }: ShipmentOptions = {}) =>
  json(200, {
    current_page: 1,
    last_page: 1,
    per_page: 15,
    total: 1,
    items: [
      {
        id: '23543495',
        number: TTN,
        status: 'Issued',
        services: [
          { service_code: 'ParcelBusiness', amount: 102, payment_status: 'ContractAfterPayment', currency_code: 'MDL' },
          ...(cod ? [{ service_code: 'COD', amount: cod.amount, payment_status: cod.paymentStatus, currency_code: 'MDL' }] : []),
        ],
        tracking: codes.map((code) => ({ code })),
        onlineTracking: { tracking_status_code: Number(codes.at(-1)) },
      },
    ],
  })

const setup = (handler: (url: URL) => Response = () => shipment()) => {
  let time = Date.now()
  const calls: URL[] = []
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input))
    if (url.pathname.endsWith('/clients/authorization')) return json(200, { jwt: 'jwt' })
    calls.push(url)
    return handler(url)
  })
  const client = createNovaPostClient({
    apiKey: 'test-key-0000000000000000000000000000',
    baseUrl: 'https://np.test/v.1.0',
    fetch: fetchMock as unknown as typeof fetch,
    now: () => time,
  })
  const endpoint = createCheckShipmentCodEndpoint({ getClient: () => client, now: () => time })

  const call = async (user: AuthUser | null, id: string | number) => {
    const req = { ...makeRequest(payload, { user }), routeParams: { id: String(id) }, i18n, t: i18n.t } as unknown as PayloadRequest
    const response = (await endpoint.handler(req)) as Response
    return { status: response.status, body: (await response.json()) as any }
  }

  return {
    calls,
    call,
    advance: (ms: number) => {
      time += ms
    },
  }
}

const makeUser = async (roles: Array<'admin' | 'manager' | 'customer'>): Promise<AuthUser> => {
  const user = await data.user()
  const updated = await payload.update({ collection: 'users', id: user.id, data: { roles, _verified: true } as never })
  return { ...updated, collection: 'users' } as AuthUser
}

const createOrder = async (extra: Record<string, unknown> = { shipment: { ttn: TTN } }) => {
  const order = await payload.create({
    collection: 'orders',
    data: { items: [{ product: productId, quantity: 1, price: 0 }], total: 0, customer: customer.id, warehouse: warehouseId, ...extra } as never,
    depth: 0,
  })
  orders.push(String(order.id))
  return order
}

const stored = (id: string | number) => payload.findByID({ collection: 'orders', id, depth: 0 })

describe('POST /orders/:id/shipment/cod', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    data = new TestData(payload)
    silenceSideEffects(payload)
    i18n = (await initI18n({ config: payload.config.i18n, context: 'api', language: 'ru' })) as unknown as PayloadRequest['i18n']

    admin = await makeUser(['admin'])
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

  it('отримувач заплатив, переказу ще немає (статус 9) — collected; сума з Nova Post', async () => {
    const api = setup()
    const order = await createOrder()

    const { status, body } = await api.call(manager, order.id)

    expect(status).toBe(200)
    expect(body.refreshed).toBe(true)
    expect(body.cod).toMatchObject({ ttn: TTN, codStatus: 'collected', codAmount: 740 })
    expect(api.calls).toHaveLength(1)
    expect(api.calls[0].pathname).toBe('/v.1.0/shipments')
    expect(api.calls[0].searchParams.getAll('numbers[]')).toEqual([TTN])

    const { shipment: saved } = await stored(order.id)
    expect(saved).toMatchObject({ codStatus: 'collected', codAmount: 740 })
    expect(saved?.codCheckedAt).toBeTruthy()
    // Статус доставки — справа трекінгу; перевірка накладеного платежу його не пише.
    expect(saved?.statusCode ?? null).toBeNull()
  })

  it('отримувач ще не заплатив — awaiting', async () => {
    const api = setup(() => shipment({ cod: { amount: 500, paymentStatus: 'NotPaid' }, codes: ['1', '4'] }))
    const order = await createOrder()

    const { body } = await api.call(admin, order.id)

    expect(body.cod).toMatchObject({ codStatus: 'awaiting', codAmount: 500 })
  })

  it('статус 10 — sent; статус 11 — received і більше не запитується', async () => {
    let codes = ['1', '9', '10']
    const api = setup(() => shipment({ codes }))
    const order = await createOrder()

    expect((await api.call(manager, order.id)).body.cod.codStatus).toBe('sent')

    codes = ['1', '9', '10', '11']
    expect((await api.call(manager, order.id)).body.cod.codStatus).toBe('received')
    expect(api.calls).toHaveLength(2)

    api.advance(24 * 60 * 60_000)
    const again = await api.call(manager, order.id)
    expect(again.body.refreshed).toBe(false)
    expect(again.body.cod.codStatus).toBe('received')
    expect(api.calls).toHaveLength(2)
  })

  it('без накладеного платежу — none', async () => {
    const api = setup(() => shipment({ cod: null }))
    const order = await createOrder()

    const { body } = await api.call(manager, order.id)

    expect(body.cod).toMatchObject({ codStatus: 'none', codAmount: null })
  })

  it('новий номер ТТН стирає стан накладеного платежу', async () => {
    const api = setup()
    const order = await createOrder()
    await api.call(manager, order.id)

    await payload.update({ collection: 'orders', id: order.id, data: { shipment: { ttn: 'SHMD0000000001' } } as never })

    const { shipment: saved } = await stored(order.id)
    expect(saved?.codStatus ?? null).toBeNull()
    expect(saved?.codCheckedAt ?? null).toBeNull()
    expect(saved?.codAmount ?? null).toBeNull()
  })

  it('клієнт — 403, гість — 401, неіснуюче — 404; API не викликається', async () => {
    const api = setup()
    const order = await createOrder()

    expect((await api.call(customer, order.id)).status).toBe(403)
    expect((await api.call(null, order.id)).status).toBe(401)
    expect((await api.call(manager, 'nonexistent')).status).toBe(404)
    expect(api.calls).toHaveLength(0)
  })

  it('без ТТН — 409 NO_TTN', async () => {
    const api = setup()
    const order = await createOrder({})

    const { status, body } = await api.call(manager, order.id)

    expect(status).toBe(409)
    expect(body.code).toBe('NO_TTN')
    expect(api.calls).toHaveLength(0)
  })

  it('Nova Post не знає номера — 404 SHIPMENT_NOT_FOUND, збережене не змінюється', async () => {
    const api = setup(() => json(200, { current_page: 1, last_page: 1, per_page: 15, total: 0, items: [] }))
    const order = await createOrder()

    const { status, body } = await api.call(manager, order.id)

    expect(status).toBe(404)
    expect(body.code).toBe('SHIPMENT_NOT_FOUND')
    expect((await stored(order.id)).shipment?.codCheckedAt ?? null).toBeNull()
  })

  it('помилка Nova Post — 502 без подробиць', async () => {
    const api = setup(() => json(500, { errors: { server: 'internal' } }))
    const order = await createOrder()

    const { status, body } = await api.call(manager, order.id)

    expect(status).toBe(502)
    expect(body).toEqual({ code: 'NOVA_POST_UNAVAILABLE', message: 'Nova Post is temporarily unavailable' })
  })

  it('проведене замовлення: статус, оплата й облік ті самі', async () => {
    const api = setup()
    const order = await createOrder()
    await shipOrder(payload, order.id)
    const before = await stored(order.id)
    const movesBefore = await payload.count({ collection: 'customer-moves', where: { customer: { equals: customer.id } } })

    const { status } = await api.call(manager, order.id)

    expect(status).toBe(200)
    const after = await stored(order.id)
    expect(after.shipment?.codStatus).toBe('collected')
    expect(after.status).toBe(before.status)
    expect(after.paymentState).toBe(before.paymentState)
    expect(after.paidBani).toBe(before.paidBani)
    expect(after.accounting).toEqual(before.accounting)
    const movesAfter = await payload.count({ collection: 'customer-moves', where: { customer: { equals: customer.id } } })
    expect(movesAfter.totalDocs).toBe(movesBefore.totalDocs)
  })
})
