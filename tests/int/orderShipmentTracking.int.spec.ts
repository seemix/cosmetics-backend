import { initI18n } from '@payloadcms/translations'
import { getPayload, type Payload, type PayloadRequest } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { createRefreshShipmentEndpoint } from '@/collections/Orders/endpoints/refreshShipment'
import config from '@/payload.config'
import { createNovaPostClient } from '@/services/novapost/client'
import { TRACKING_CACHE_MS } from '@/services/novapost/tracking'

import { makeRequest, TestData } from './helpers/fixtures'
import { silenceSideEffects } from './helpers/orderCall'
import { shipOrder } from './helpers/ship'
import { cleanupStock, deleteDocumentsDirectly, stockUp, type AuthUser } from './helpers/stock'

/** N8 (В28): трекінг на вимогу. Мережі немає: `fetch` клієнта Nova Post підмінений, ключ вигаданий. */

let payload: Payload
let data: TestData
let admin: AuthUser
let manager: AuthUser
let customer: AuthUser
let stranger: AuthUser
let productId: string
let warehouseId: string
let previousSettings: Record<string, unknown>
let i18n: PayloadRequest['i18n']

const tag = `TRACK-${Date.now()}`
const orders: string[] = []
const TTN = 'SHMD7952188063'

const idOf = (value: unknown) => String(typeof value === 'object' && value ? (value as { id: unknown }).id : value)

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const history = (...codes: Array<[number, string]>) =>
  json(200, {
    items: [
      {
        id: 1,
        number: TTN,
        history_tracking: codes.map(([code, code_name], index) => ({
          code,
          code_name,
          country_code: 'MD',
          settlement: 'Chișinău',
          date: `2026-12-0${index + 1} 10:00:00`,
        })),
      },
    ],
  })

/** Ендпоінт з власним клієнтом, підміненим `fetch` і керованим часом. */
const setup = (handler: (url: URL) => Response = () => history([1, 'Gata'], [6, 'A sosit în orașul destinatarului'])) => {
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
  const endpoint = createRefreshShipmentEndpoint({ getClient: () => client, now: () => time })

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

describe('N8: POST /orders/:id/shipment/refresh', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    data = new TestData(payload)
    silenceSideEffects(payload)
    i18n = (await initI18n({ config: payload.config.i18n, context: 'api', language: 'ru' })) as unknown as PayloadRequest['i18n']

    admin = await makeUser(['admin'])
    manager = await makeUser(['manager'])
    customer = await makeUser(['customer'])
    stranger = await makeUser(['customer'])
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

  it('власник оновлює статус: останній запис історії, назва зі словника мовою запиту', async () => {
    const api = setup()
    const order = await createOrder()

    const { status, body } = await api.call(customer, order.id)

    expect(status).toBe(200)
    expect(body.refreshed).toBe(true)
    expect(body.shipment).toMatchObject({ ttn: TTN, statusCode: '6', statusText: 'Прибыло в город получателя', final: false })
    expect(api.calls).toHaveLength(1)
    expect(api.calls[0].pathname).toBe('/v.1.0/shipments/tracking/history')
    expect(api.calls[0].searchParams.getAll('numbers[]')).toEqual([TTN])

    const { shipment } = await stored(order.id)
    expect(shipment).toMatchObject({ ttn: TTN, statusCode: '6', statusText: 'A sosit în orașul destinatarului' })
    expect(shipment?.statusUpdatedAt).toBeTruthy()
  })

  it('кеш 30 хв: повторний запит без виклику API, після 30 хв — новий', async () => {
    const api = setup()
    const order = await createOrder()

    await api.call(customer, order.id)
    api.advance(TRACKING_CACHE_MS - 60_000)
    const cached = await api.call(manager, order.id)

    expect(cached.status).toBe(200)
    expect(cached.body.refreshed).toBe(false)
    expect(cached.body.shipment.statusCode).toBe('6')
    expect(api.calls).toHaveLength(1)

    api.advance(2 * 60_000)
    const fresh = await api.call(manager, order.id)
    expect(fresh.body.refreshed).toBe(true)
    expect(api.calls).toHaveLength(2)
  })

  it('кінцевий статус більше не запитується', async () => {
    const api = setup(() => history([6, 'A sosit'], [9, 'Livrat']))
    const order = await createOrder()

    const first = await api.call(admin, order.id)
    expect(first.body.shipment).toMatchObject({ statusCode: '9', statusText: 'Доставлено', final: true })

    api.advance(10 * TRACKING_CACHE_MS)
    const again = await api.call(admin, order.id)

    expect(again.body.refreshed).toBe(false)
    expect(api.calls).toHaveLength(1)
  })

  it('код без назви в словнику — текст з API', async () => {
    const api = setup(() => history([13, 'Centru de sortare tranzit']))
    const order = await createOrder()

    const { body } = await api.call(customer, order.id)

    expect(body.shipment).toMatchObject({ statusCode: '13', statusText: 'Centru de sortare tranzit' })
  })

  it('чуже замовлення — 404, гість — 401; API не викликається', async () => {
    const api = setup()
    const order = await createOrder()

    expect((await api.call(stranger, order.id)).status).toBe(404)
    expect((await api.call(null, order.id)).status).toBe(401)
    expect((await api.call(customer, 'nonexistent')).status).toBe(404)
    expect(api.calls).toHaveLength(0)
    expect((await stored(order.id)).shipment?.statusCode ?? null).toBeNull()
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
    const api = setup(() => json(404, { errors: { errorMessage: 'not_found' } }))
    const order = await createOrder()

    const { status, body } = await api.call(manager, order.id)

    expect(status).toBe(404)
    expect(body.code).toBe('SHIPMENT_NOT_FOUND')
    expect((await stored(order.id)).shipment?.statusUpdatedAt ?? null).toBeNull()
  })

  it('помилка Nova Post — 502 без подробиць', async () => {
    const api = setup(() => json(500, { errors: { server: 'internal' } }))
    const order = await createOrder()

    const { status, body } = await api.call(manager, order.id)

    expect(status).toBe(502)
    expect(body).toEqual({ code: 'NOVA_POST_UNAVAILABLE', message: 'Nova Post is temporarily unavailable' })
  })

  it('проведене замовлення оновлюється менеджером; статус, оплата й облік ті самі', async () => {
    const api = setup()
    const order = await createOrder()
    await shipOrder(payload, order.id)
    const before = await stored(order.id)
    expect(before.status).toBe('shipped')
    const movesBefore = await payload.count({ collection: 'customer-moves', where: { customer: { equals: customer.id } } })

    const { status, body } = await api.call(manager, order.id)

    expect(status).toBe(200)
    expect(body.refreshed).toBe(true)
    const after = await stored(order.id)
    expect(after.shipment).toMatchObject({ ttn: TTN, statusCode: '6' })
    expect(after.status).toBe(before.status)
    expect(after.paymentState).toBe(before.paymentState)
    expect(after.paidBani).toBe(before.paidBani)
    expect(after.total).toBe(before.total)
    expect(after.accounting).toEqual(before.accounting)
    const movesAfter = await payload.count({ collection: 'customer-moves', where: { customer: { equals: customer.id } } })
    expect(movesAfter.totalDocs).toBe(movesBefore.totalDocs)
  })
})
