import { createLocalReq, getPayload, type Payload, type PayloadRequest } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import {
  cancelShipmentEndpoint,
  createShipmentEndpoint,
  printShipmentEndpoint,
  shipmentPreview,
} from '@/collections/Orders/endpoints/orderShipment'
import config from '@/payload.config'
import type { User } from '@/payload-types'
import { createNovaPostClient } from '@/services/novapost/client'
import {
  buildShipmentRequest,
  parseShipmentOptions,
  toMoldovaPhone,
  type ShipmentOptions,
} from '@/services/novapost/shipments'

import { TestData } from './helpers/fixtures'
import { silenceSideEffects } from './helpers/orderCall'
import { shipOrder } from './helpers/ship'
import { cleanupStock, deleteDocumentsDirectly, stockUp, type AuthUser } from './helpers/stock'

/**
 * N10 (В28): створення й анулювання декларації Nova Post з адмінки. Мережі немає: `fetch` клієнта підмінений.
 * Формат тіла `POST /shipments` і відповідей узято з перевірки в sandbox 2026-12-11.
 */

let payload: Payload
let data: TestData
let admin: AuthUser
let manager: AuthUser
let customer: AuthUser
let productId: string
let warehouseId: string
let previousAccounting: Record<string, unknown>
let previousDelivery: Record<string, unknown>

const tag = `NPCREATE-${Date.now()}`
const orders: string[] = []
const TTN = 'SHMD0016935770'

const idOf = (value: unknown) => String(typeof value === 'object' && value ? (value as { id: unknown }).id : value)

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const SETTINGS = {
  sender: {
    name: 'SRL Test Cosmetics',
    phone: '069 123 456',
    divisions: [
      {
        id: 'a00000000000000000000001',
        settlement: { ref: '175133', name: 'Chișinău' },
        division: { ref: '1835788', name: 'Chișinău 5', number: '2075/5' },
        isDefault: false,
      },
      {
        id: 'a00000000000000000000002',
        settlement: { ref: '175140', name: 'Bălți' },
        division: { ref: '1835900', name: 'Bălți 1', number: '3100/1' },
        isDefault: true,
      },
    ],
  },
  cod: {
    firstName: 'Ion',
    lastName: 'Popescu',
    phone: '+37369123457',
    email: 'shop@example.com',
    taxPayerId: '2000012345678',
    commissionPayer: 'Recipient',
  },
  parcel: { description: 'Cosmetice', weightKg: 1, lengthCm: 30, widthCm: 20, heightCm: 10 },
} as const

const WAREHOUSE_ADDRESS = {
  name: 'Maria Rusu',
  phone: '+37360000002',
  email: 'maria@example.com',
  city: 'Chișinău',
  address: 'Poștomat',
  deliveryMethod: 'novapost',
  deliveryType: 'warehouse',
  country: 'MD',
  settlementRef: '175133',
  settlementName: 'Chișinău',
  divisionRef: '1835696',
  divisionNumber: '2015/2186',
  divisionName: 'Chișinău 5',
  divisionCategory: 'PostBranch',
}

const OPTIONS: ShipmentOptions = {
  payerType: 'Recipient',
  places: 1,
  weightKg: 1,
  lengthCm: 30,
  widthCm: 20,
  heightCm: 10,
  declaredValue: 500,
  codAmount: null,
  description: 'Cosmetice',
  senderDivisionId: null,
}

const created = (id = 5925693, number = TTN) =>
  json(201, { id, number, scheduledDeliveryDate: '2026-12-12T07:00:00.000000Z', status: 'ReadyToShip', cost: 25, parcelsAmount: 1 })

type Call = { method: string; url: URL; body: any }

/** Ендпоінти з власним клієнтом і підміненим `fetch`. */
const setup = (handler: (call: Call) => Response = () => created()) => {
  const calls: Call[] = []
  const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    if (url.pathname.endsWith('/clients/authorization')) return json(200, { jwt: 'jwt' })
    const call = { method: init?.method ?? 'GET', url, body: init?.body ? JSON.parse(String(init.body)) : undefined }
    calls.push(call)
    return handler(call)
  })
  const client = createNovaPostClient({
    apiKey: 'test-key-0000000000000000000000000000',
    baseUrl: 'https://np.test/v.1.0',
    fetch: fetchMock as unknown as typeof fetch,
  })
  const createEndpoint = createShipmentEndpoint({ getClient: () => client })
  const cancelEndpoint = cancelShipmentEndpoint({ getClient: () => client })
  const printEndpoint = printShipmentEndpoint({ getClient: () => client })

  const request = async (user: AuthUser | null, id: string | number, body?: unknown, query?: Record<string, string>) => {
    const req = (await createLocalReq({ user: (user ? { ...user, collection: 'users' } : undefined) as User }, payload)) as PayloadRequest
    if (!user) req.user = null
    req.routeParams = { id: String(id) }
    if (body !== undefined) req.data = body as Record<string, unknown>
    if (query) req.query = query
    return req
  }
  const respond = async (response: Response) => ({ status: response.status, body: (await response.json()) as any })

  return {
    calls,
    create: async (user: AuthUser | null, id: string | number, body: unknown = { ...OPTIONS }) =>
      respond((await createEndpoint.handler(await request(user, id, body))) as Response),
    cancel: async (user: AuthUser | null, id: string | number) =>
      respond((await cancelEndpoint.handler(await request(user, id))) as Response),
    preview: async (user: AuthUser | null, id: string | number) =>
      respond((await shipmentPreview.handler(await request(user, id))) as Response),
    print: async (user: AuthUser | null, id: string | number, document: string) =>
      (await printEndpoint.handler(await request(user, id, undefined, { document }))) as Response,
  }
}

const makeUser = async (roles: Array<'admin' | 'manager' | 'customer'>): Promise<AuthUser> => {
  const user = await data.user()
  const updated = await payload.update({ collection: 'users', id: user.id, data: { roles, _verified: true } as never })
  return { ...updated, collection: 'users' } as AuthUser
}

const createOrder = async (extra: Record<string, unknown> = {}) => {
  const order = await payload.create({
    collection: 'orders',
    data: {
      items: [{ product: productId, quantity: 1, price: 0 }],
      total: 0,
      customer: customer.id,
      warehouse: warehouseId,
      shippingAddress: WAREHOUSE_ADDRESS,
      ...extra,
    } as never,
    depth: 0,
  })
  orders.push(String(order.id))
  return order
}

const stored = (id: string | number) => payload.findByID({ collection: 'orders', id, depth: 0 })

describe('N10: тіло запиту Nova Post', () => {
  const order = { orderNumber: 'ORD-1', shippingAddress: WAREHOUSE_ADDRESS } as never

  it('телефон Молдови нормалізується в E.164', () => {
    expect(toMoldovaPhone('069 123 456')).toBe('+37369123456')
    expect(toMoldovaPhone('+373 69-123-456')).toBe('+37369123456')
    expect(toMoldovaPhone('37369123456')).toBe('+37369123456')
    expect(toMoldovaPhone('69123456')).toBe('+37369123456')
    expect(toMoldovaPhone('+380501234567')).toBe('+380501234567')
    expect(toMoldovaPhone('12345')).toBeNull()
    expect(toMoldovaPhone(null)).toBeNull()
  })

  it('відділення: отримувач за divisionId, відправник з налаштувань, номер замовлення в clientOrder', () => {
    const result = buildShipmentRequest(order, SETTINGS, { ...OPTIONS, senderDivisionId: 'a00000000000000000000001' })

    expect(result).toEqual({
      ok: true,
      body: {
        payerType: 'Recipient',
        clientOrder: 'ORD-1',
        sender: { name: 'SRL Test Cosmetics', phone: '+37369123456', countryCode: 'MD', settlementId: 175133, divisionId: 1835788 },
        recipient: {
          name: 'Maria Rusu',
          phone: '+37360000002',
          email: 'maria@example.com',
          countryCode: 'MD',
          settlementId: 175133,
          divisionId: 1835696,
        },
        parcels: [
          {
            rowNumber: 1,
            cargoCategory: 'parcel',
            parcelDescription: 'Cosmetice',
            insuranceCost: 500,
            actualWeight: 1000,
            length: 300,
            width: 200,
            height: 100,
          },
        ],
      },
    })
  })

  it("кур'єр: адреса в addressParts", () => {
    const courier = {
      orderNumber: 'ORD-2',
      shippingAddress: {
        ...WAREHOUSE_ADDRESS,
        deliveryType: 'courier',
        divisionRef: null,
        street: 'bulevardul Decebal',
        house: '91',
        apartment: '12',
        postalCode: 'MD-2015',
      },
    } as never

    const result = buildShipmentRequest(courier, SETTINGS, OPTIONS)

    expect(result.ok && result.body.recipient).toEqual({
      name: 'Maria Rusu',
      phone: '+37360000002',
      email: 'maria@example.com',
      countryCode: 'MD',
      settlementId: 175133,
      addressParts: { city: 'Chișinău', street: 'bulevardul Decebal', building: '91', flat: '12', postCode: 'MD-2015' },
    })
  })

  it('кілька місць: вага й оцінка діляться порівну, остача оцінки — на перше місце', () => {
    const result = buildShipmentRequest(order, SETTINGS, { ...OPTIONS, places: 3, weightKg: 2.5, declaredValue: 100 })

    expect(result.ok && result.body.parcels.map((parcel) => [parcel.rowNumber, parcel.actualWeight, parcel.insuranceCost])).toEqual([
      [1, 830, 33.34],
      [2, 830, 33.33],
      [3, 830, 33.33],
    ])
  })

  it('накладений платіж: послуга COD готівкою з даними отримувача грошей', () => {
    const result = buildShipmentRequest(order, SETTINGS, { ...OPTIONS, codAmount: 300 })

    expect(result.ok && result.body.services).toEqual([
      {
        serviceCode: 'COD',
        shipmentParcelRowNumber: null,
        amount: 300,
        contractNumber: null,
        payerType: 'Recipient',
        additionalParameters: {
          cod: {
            cash: {
              amount: 300,
              currencyCode: 'MDL',
              commissionPayer: 'Recipient',
              firstName: 'Ion',
              lastName: 'Popescu',
              phone: '37369123457',
              taxPayerId: '2000012345678',
              email: 'shop@example.com',
            },
            card: null,
            bankAccount: null,
          },
        },
      },
    ])
  })

  it('відділення відправки: типове без вибору, вибране за id, перше — якщо типового немає', () => {
    const senderOf = (settings: unknown, senderDivisionId: string | null = null) => {
      const result = buildShipmentRequest(order, settings as never, { ...OPTIONS, senderDivisionId })
      return result.ok ? result.body.sender : result
    }

    expect(senderOf(SETTINGS)).toMatchObject({ settlementId: 175140, divisionId: 1835900 })
    expect(senderOf(SETTINGS, 'a00000000000000000000001')).toMatchObject({ settlementId: 175133, divisionId: 1835788 })
    const noDefault = { sender: { ...SETTINGS.sender, divisions: SETTINGS.sender.divisions.map((row) => ({ ...row, isDefault: false })) } }
    expect(senderOf(noDefault)).toMatchObject({ divisionId: 1835788 })

    expect(senderOf(SETTINGS, 'gone')).toEqual({ ok: false, code: 'SENDER_NOT_CONFIGURED', fields: ['senderDivisionId'] })
    const unpicked = { sender: { ...SETTINGS.sender, divisions: [{ id: 'x', settlement: { ref: '175133' }, division: null }] } }
    expect(senderOf(unpicked)).toEqual({ ok: false, code: 'SENDER_NOT_CONFIGURED', fields: ['sender.divisions'] })
  })

  it('фірма-відправник: з IDNO передаються companyName і companyTin, без нього — лише name', () => {
    const withCompany = buildShipmentRequest(order, { sender: { ...SETTINGS.sender, companyTin: ' 1003600000000 ' } }, OPTIONS)
    expect(withCompany.ok && withCompany.body.sender).toMatchObject({
      name: 'SRL Test Cosmetics',
      companyName: 'SRL Test Cosmetics',
      companyTin: '1003600000000',
    })

    const without = buildShipmentRequest(order, SETTINGS, OPTIONS)
    expect(without.ok && without.body.sender).not.toHaveProperty('companyTin')

    expect(buildShipmentRequest(order, { sender: { ...SETTINGS.sender, companyTin: '123' } }, OPTIONS)).toEqual({
      ok: false,
      code: 'SENDER_NOT_CONFIGURED',
      fields: ['sender.companyTin'],
    })
  })

  it('чого бракує: спосіб не Nova Post, відправник, отримувач грошей, адреса', () => {
    expect(buildShipmentRequest({ shippingAddress: { ...WAREHOUSE_ADDRESS, deliveryMethod: 'other' } } as never, SETTINGS, OPTIONS)).toEqual({
      ok: false,
      code: 'NOT_NOVAPOST',
    })
    expect(buildShipmentRequest(order, { sender: { name: 'X' } }, OPTIONS)).toMatchObject({
      ok: false,
      code: 'SENDER_NOT_CONFIGURED',
      fields: ['sender.phone', 'sender.divisions'],
    })
    expect(buildShipmentRequest(order, { sender: SETTINGS.sender }, { ...OPTIONS, codAmount: 10 })).toMatchObject({
      ok: false,
      code: 'COD_NOT_CONFIGURED',
    })
    expect(
      buildShipmentRequest({ shippingAddress: { ...WAREHOUSE_ADDRESS, phone: '12', divisionRef: null } } as never, SETTINGS, OPTIONS),
    ).toEqual({ ok: false, code: 'ADDRESS_INCOMPLETE', fields: ['phone', 'divisionRef'] })
  })

  it('параметри вікна перевіряються', () => {
    expect(parseShipmentOptions({ ...OPTIONS, places: '2', weightKg: '1,5', codAmount: '' })).toEqual({
      ok: true,
      options: { ...OPTIONS, places: 2, weightKg: 1.5, codAmount: null },
    })
    expect(
      parseShipmentOptions({ ...OPTIONS, payerType: 'ThirdPerson', places: 0, weightKg: -1, declaredValue: 0, codAmount: 0, description: ' ' }),
    ).toEqual({ ok: false, fields: ['payerType', 'places', 'weightKg', 'declaredValue', 'codAmount', 'description'] })
  })
})

describe('N10: POST/DELETE /orders/:id/shipment', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    data = new TestData(payload)
    silenceSideEffects(payload)

    admin = await makeUser(['admin'])
    manager = await makeUser(['manager'])
    customer = await makeUser(['customer'])
    productId = String((await data.product({ brand: String((await data.brand()).id), retailPrice: 100 })).id)
    const warehouse = await payload.create({ collection: 'warehouses', data: { name: `${tag} wh`, code: tag } })
    warehouseId = String(warehouse.id)
    await stockUp(payload, productId, warehouseId, 100, 100000)

    const accounting = await payload.findGlobal({ slug: 'accounting-settings', depth: 0 })
    previousAccounting = {
      stockControlEnabled: accounting.stockControlEnabled ?? false,
      defaultAdminWarehouse: accounting.defaultAdminWarehouse ? idOf(accounting.defaultAdminWarehouse) : null,
    }
    await payload.updateGlobal({
      slug: 'accounting-settings',
      data: { stockControlEnabled: true, defaultAdminWarehouse: warehouseId } as never,
    })

    const delivery = await payload.findGlobal({ slug: 'delivery-settings', depth: 0 })
    previousDelivery = { sender: delivery.sender ?? {}, cod: delivery.cod ?? {}, parcel: delivery.parcel ?? {} }
    await payload.updateGlobal({ slug: 'delivery-settings', data: SETTINGS as never })
  })

  afterAll(async () => {
    await payload.updateGlobal({ slug: 'accounting-settings', data: previousAccounting as never }).catch(() => {})
    await payload.updateGlobal({ slug: 'delivery-settings', data: previousDelivery as never }).catch(() => {})
    await payload.delete({ collection: 'customer-moves', where: { customer: { equals: customer.id } } })
    await payload.delete({ collection: 'customer-balances', where: { customer: { equals: customer.id } } })
    await deleteDocumentsDirectly(payload, 'orders', orders)
    await cleanupStock(payload, [productId], [warehouseId])
    await data.cleanup()
    vi.restoreAllMocks()
  })

  it('manager створює декларацію: запит у Nova Post і ttn, ttnRef, createdVia = api, codAmount у замовленні', async () => {
    const api = setup()
    const order = await createOrder()

    const { status, body } = await api.create(manager, order.id, { ...OPTIONS, payerType: 'Sender', codAmount: 300 })

    expect(status).toBe(201)
    expect(body.shipment).toEqual({
      ttn: TTN,
      ttnRef: '5925693',
      cost: 25,
      scheduledDeliveryDate: '2026-12-12T07:00:00.000000Z',
      codAmount: 300,
    })
    expect(api.calls).toHaveLength(1)
    expect(api.calls[0].method).toBe('POST')
    expect(api.calls[0].url.pathname).toBe('/v.1.0/shipments')
    expect(api.calls[0].body).toMatchObject({
      payerType: 'Sender',
      sender: { divisionId: 1835900 },
      recipient: { divisionId: 1835696, phone: '+37360000002' },
      services: [{ serviceCode: 'COD', amount: 300 }],
    })

    const { shipment } = await stored(order.id)
    expect(shipment).toMatchObject({ ttn: TTN, ttnRef: '5925693', createdVia: 'api', carrier: 'novapost', codAmount: 300 })
  })

  it('повторне створення при наявній ТТН — 409 TTN_EXISTS без запиту до API', async () => {
    const api = setup()
    const order = await createOrder({ shipment: { ttn: 'SHMD7952188063' } })

    const { status, body } = await api.create(admin, order.id)

    expect(status).toBe(409)
    expect(body.code).toBe('TTN_EXISTS')
    expect(api.calls).toHaveLength(0)
  })

  it('customer — 403, гість — 401; невалідні параметри — 400 з fields', async () => {
    const api = setup()
    const order = await createOrder()

    expect((await api.create(customer, order.id)).status).toBe(403)
    expect((await api.create(null, order.id)).status).toBe(401)
    const invalid = await api.create(manager, order.id, { ...OPTIONS, places: 0 })
    expect(invalid).toMatchObject({ status: 400, body: { code: 'INVALID_PARAMS', fields: ['places'] } })
    expect(api.calls).toHaveLength(0)
  })

  it('Nova Post відхиляє — 422 з текстами помилок, у замовленні нічого не змінюється', async () => {
    const api = setup(() => json(422, { errors: { errorMessage: "Division with id '1835696' not found" } }))
    const order = await createOrder()

    const { status, body } = await api.create(manager, order.id)

    expect(status).toBe(422)
    expect(body).toMatchObject({
      code: 'NOVA_POST_REJECTED',
      errors: { errorMessage: "Division with id '1835696' not found" },
    })
    expect((await stored(order.id)).shipment?.ttn ?? null).toBeNull()
  })

  it('помилка мережі Nova Post — 502, запит створення не повторюється', async () => {
    const api = setup(() => json(503, { errors: { server: 'unavailable' } }))
    const order = await createOrder()

    const { status, body } = await api.create(manager, order.id)

    expect(status).toBe(502)
    expect(body.code).toBe('NOVA_POST_UNAVAILABLE')
    expect(api.calls).toHaveLength(1)
  })

  it('спосіб доставки не Nova Post — 409 NOT_NOVAPOST', async () => {
    const api = setup()
    const order = await createOrder({
      shippingAddress: { name: 'Maria Rusu', phone: '+37360000002', email: 'maria@example.com', deliveryMethod: 'other' },
    })

    const { status, body } = await api.create(manager, order.id)

    expect(status).toBe(409)
    expect(body.code).toBe('NOT_NOVAPOST')
    expect(api.calls).toHaveLength(0)
  })

  it('швидка продажа: декларацію не створити й номер не ввести', async () => {
    const api = setup()
    const order = await createOrder()
    // `quickSale` ставить лише система, тож позначаємо повз хуки.
    await payload.db.updateOne({ collection: 'orders', id: order.id, data: { quickSale: true } })

    expect(await api.create(manager, order.id)).toMatchObject({ status: 409, body: { code: 'QUICK_SALE' } })
    expect((await api.preview(manager, order.id)).body.problem).toEqual({ code: 'QUICK_SALE' })
    await expect(
      payload.update({ collection: 'orders', id: order.id, data: { shipment: { ttn: 'SHMD7952188063' } } as never }),
    ).rejects.toThrow()
    expect((await stored(order.id)).shipment?.ttn ?? null).toBeNull()
    expect(api.calls).toHaveLength(0)
  })

  it('проведене замовлення: декларація створюється, статус, оплата й облік ті самі', async () => {
    const api = setup()
    const order = await createOrder()
    await shipOrder(payload, order.id)
    const before = await stored(order.id)
    expect(before.status).toBe('shipped')

    const { status } = await api.create(manager, order.id)

    expect(status).toBe(201)
    const after = await stored(order.id)
    expect(after.shipment?.ttn).toBe(TTN)
    expect(after.status).toBe(before.status)
    expect(after.paymentState).toBe(before.paymentState)
    expect(after.paidBani).toBe(before.paidBani)
    expect(after.accounting).toEqual(before.accounting)
  })

  it('вікно: типові параметри з налаштувань і причина, чому створити не вийде', async () => {
    const api = setup()
    const order = await createOrder()

    const { status, body } = await api.preview(manager, order.id)

    expect(status).toBe(200)
    expect(body).toMatchObject({
      problem: null,
      codConfigured: true,
      deliveryMethod: 'novapost',
      defaults: {
        payerType: 'Recipient',
        places: 1,
        weightKg: 1,
        lengthCm: 30,
        description: 'Cosmetice',
        senderDivisionId: 'a00000000000000000000002',
      },
      senderDivisions: [
        { id: 'a00000000000000000000001', label: 'Chișinău 5, №2075/5', isDefault: false },
        { id: 'a00000000000000000000002', label: 'Bălți 1, №3100/1', isDefault: true },
      ],
    })

    const withTtn = await createOrder({ shipment: { ttn: 'SHMD7952188063' } })
    expect((await api.preview(manager, withTtn.id)).body.problem).toEqual({ code: 'TTN_EXISTS' })
    expect((await api.preview(customer, order.id)).status).toBe(403)
  })

  it('відділення з вікна йде у відправника; два типові відділення налаштування не приймають', async () => {
    const api = setup()
    const order = await createOrder()

    const { status } = await api.create(manager, order.id, { ...OPTIONS, senderDivisionId: 'a00000000000000000000001' })

    expect(status).toBe(201)
    expect(api.calls[0].body.sender).toMatchObject({ settlementId: 175133, divisionId: 1835788 })

    const twoDefaults = SETTINGS.sender.divisions.map((row) => ({ ...row, isDefault: true }))
    await expect(
      payload.updateGlobal({ slug: 'delivery-settings', data: { sender: { ...SETTINGS.sender, divisions: twoDefaults } } as never }),
    ).rejects.toThrow()
    const tooMany = [...SETTINGS.sender.divisions, { ...SETTINGS.sender.divisions[0], id: undefined }, { ...SETTINGS.sender.divisions[0], id: undefined }]
    await expect(
      payload.updateGlobal({
        slug: 'delivery-settings',
        data: { sender: { ...SETTINGS.sender, divisions: tooMany.map((row) => ({ ...row, isDefault: false })) } } as never,
      }),
    ).rejects.toThrow()
  })

  it('анулювання: DELETE за ttnRef, група shipment очищається', async () => {
    const api = setup(({ method }) => (method === 'DELETE' ? json(200, { deletedAt: '2026-12-11T19:54:12Z' }) : created()))
    const order = await createOrder()
    await api.create(manager, order.id, { ...OPTIONS, codAmount: 300 })

    const { status, body } = await api.cancel(manager, order.id)

    expect(status).toBe(200)
    expect(body).toEqual({ cancelled: true })
    expect(api.calls.at(-1)).toMatchObject({ method: 'DELETE' })
    expect(api.calls.at(-1)?.url.pathname).toBe('/v.1.0/shipments/5925693')
    const { shipment } = await stored(order.id)
    expect(shipment?.ttn ?? null).toBeNull()
    expect(shipment?.ttnRef ?? null).toBeNull()
    expect(shipment?.createdVia ?? null).toBeNull()
    expect(shipment?.codAmount ?? null).toBeNull()
  })

  it('анулювання: уже видалене в Nova Post прибирається із замовлення', async () => {
    const api = setup(({ method }) =>
      method === 'DELETE' ? json(422, { errors: { errorMessage: 'shipment_was_deleted' } }) : created(),
    )
    const order = await createOrder()
    await api.create(manager, order.id)

    expect((await api.cancel(manager, order.id)).status).toBe(200)
    expect((await stored(order.id)).shipment?.ttn ?? null).toBeNull()
  })

  it('анулювання: Nova Post відмовляє (відправлення прийняте) — 422, номер лишається', async () => {
    const api = setup(({ method }) =>
      method === 'DELETE' ? json(422, { errors: { status: 'Shipment can be deleted only in ReadyToShip status' } }) : created(),
    )
    const order = await createOrder()
    await api.create(manager, order.id)

    const { status, body } = await api.cancel(manager, order.id)

    expect(status).toBe(422)
    expect(body.code).toBe('NOVA_POST_REJECTED')
    expect((await stored(order.id)).shipment).toMatchObject({ ttn: TTN, createdVia: 'api' })
  })

  it('анулювання номера, введеного вручну, — 409 MANUAL_TTN без запиту до API; без номера — 409 NO_TTN', async () => {
    const api = setup()
    const manual = await createOrder({ shipment: { ttn: 'SHMD7952188063' } })
    const empty = await createOrder()

    expect((await api.cancel(manager, manual.id)).body.code).toBe('MANUAL_TTN')
    expect((await api.cancel(manager, empty.id)).body.code).toBe('NO_TTN')
    expect(api.calls).toHaveLength(0)
  })

  it('друк: маркування й накладна (type=international) — PDF за номером ТТН', async () => {
    const pdf = new TextEncoder().encode('%PDF-1.4 test')
    const api = setup(() => new Response(pdf, { status: 200, headers: { 'Content-Type': 'application/pdf' } }))
    const order = await createOrder({ shipment: { ttn: 'SHMD7952188063' } })

    const marking = await api.print(manager, order.id, 'marking')
    expect(marking.status).toBe(200)
    expect(marking.headers.get('Content-Type')).toBe('application/pdf')
    expect(await marking.text()).toBe('%PDF-1.4 test')
    expect(api.calls[0].url.pathname).toBe('/v.1.0/shipments/print')
    expect(api.calls[0].url.searchParams.getAll('numbers[]')).toEqual(['SHMD7952188063'])
    expect(api.calls[0].url.searchParams.get('type')).toBe('marking')

    expect((await api.print(admin, order.id, 'waybill')).status).toBe(200)
    expect(api.calls[1].url.searchParams.get('type')).toBe('international')
  })

  it('друк: без номера — 409 NO_TTN, невідомий документ — 400, customer — 403; без запиту до API', async () => {
    const api = setup()
    const empty = await createOrder()
    const withTtn = await createOrder({ shipment: { ttn: 'SHMD7952188063' } })

    expect((await api.print(manager, empty.id, 'marking')).status).toBe(409)
    expect((await api.print(manager, withTtn.id, 'label')).status).toBe(400)
    expect((await api.print(customer, withTtn.id, 'marking')).status).toBe(403)
    expect(api.calls).toHaveLength(0)
  })

  it('друк: Nova Post відмовляє — 422 з текстами; відповідь не PDF — 502', async () => {
    const order = await createOrder({ shipment: { ttn: 'SHMD7952188063' } })

    const rejected = setup(() => json(404, { errors: { numbers: 'Shipment not found' } }))
    const response = await rejected.print(manager, order.id, 'marking')
    expect(response.status).toBe(422)
    expect(await response.json()).toMatchObject({ code: 'NOVA_POST_REJECTED', errors: { numbers: 'Shipment not found' } })

    const notPdf = setup(() => json(200, { items: [] }))
    expect((await notPdf.print(manager, order.id, 'marking')).status).toBe(502)
  })

  it('ручна зміна номера після створення через API: createdVia = manual, ttnRef і codAmount стерто', async () => {
    const api = setup()
    const order = await createOrder()
    await api.create(manager, order.id, { ...OPTIONS, codAmount: 300 })

    await payload.update({ collection: 'orders', id: order.id, data: { shipment: { ttn: 'SHMD7952188063' } } as never })

    expect((await stored(order.id)).shipment).toMatchObject({
      ttn: 'SHMD7952188063',
      createdVia: 'manual',
      ttnRef: null,
      codAmount: null,
    })
  })
})
