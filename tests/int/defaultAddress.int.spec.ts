import { getPayload, type Payload } from 'payload'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { getDefaultAddress } from '@/collections/Addresses/endpoints/getDefaultAddress'
import config from '@/payload.config'

import { makeRequest, TestData } from './helpers/fixtures'
import {
  callCreateOrder,
  legacyShippingSnapshot,
  loadOrder,
  shippingAddress as otherAddress,
  silenceSideEffects,
} from './helpers/orderCall'

/** N6 (В28, Q6): `GET /addresses/default` — предзаповнення checkout. */

let payload: Payload
let data: TestData
let productId: string

const addresses: Array<string | number> = []

const addressFields = (extra: Record<string, unknown> = {}) => ({
  firstName: 'Ion',
  lastName: 'Popescu',
  phone: '+37360000001',
  deliveryType: 'warehouse',
  settlement: { ref: '175133', name: 'Chișinău' },
  division: { ref: '1835000', number: '2001/1', name: 'Oficiu nr.1', category: 'PostBranch' },
  ...extra,
})

const savedAddress = async (customer: string, extra: Record<string, unknown> = {}) => {
  const doc = await payload.create({ collection: 'addresses', data: { ...addressFields(extra), customer } as never })
  addresses.push(doc.id)
  return doc
}

const order = async (user: unknown, body: Record<string, unknown>) => {
  const response = await callCreateOrder(payload, {
    user,
    body: { items: [{ product: productId, quantity: 1 }], ...body },
  })
  expect(response.status).toBe(201)
  return loadOrder(payload, data, response.body.order.id)
}

const callDefault = async (user?: unknown, customer?: string) => {
  const req = makeRequest(payload, { user })
  if (customer) Object.assign(req, { searchParams: new URLSearchParams({ customer }) })
  const response = (await getDefaultAddress.handler(req)) as Response
  return { status: response.status, body: (await response.json()) as any }
}

describe('GET /addresses/default (N6)', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    data = new TestData(payload)
    silenceSideEffects(payload)
    const brand = await data.brand()
    productId = (await data.product({ brand: brand.id, retailPrice: 100 })).id
  })

  afterEach(async () => {
    for (const id of addresses.splice(0)) await payload.delete({ collection: 'addresses', id }).catch(() => {})
  })

  afterAll(async () => {
    await data.cleanup()
    vi.restoreAllMocks()
  })

  it('зареєстрований у колекції addresses', () => {
    const endpoints = payload.collections.addresses.config.endpoints || []
    expect(endpoints.some((e) => e.path === '/default' && e.method === 'get')).toBe(true)
  })

  it('гість — 401', async () => {
    expect((await callDefault()).status).toBe(401)
  })

  it('немає ні замовлень, ні адрес — порожньо', async () => {
    const user = await data.user()
    const { status, body } = await callDefault(user)

    expect(status).toBe(200)
    expect(body).toEqual({ addressId: null, address: null })
  })

  it('адреса з останнього замовлення, навіть якщо є новіша збережена', async () => {
    const user = await data.user()
    const first = await savedAddress(user.id, { label: 'Дім' })
    const second = await savedAddress(user.id, { label: 'Робота' })
    await order(user, { addressId: second.id })
    await order(user, { addressId: first.id })
    await savedAddress(user.id, { label: 'Нова' })

    const { body } = await callDefault(user)

    expect(body.addressId).toBe(String(first.id))
    expect(body.address).toMatchObject({ label: 'Дім', firstName: 'Ion' })
  })

  it('разова адреса в останньому замовленні — знімок без addressId', async () => {
    const user = await data.user()
    await savedAddress(user.id)
    await order(user, { shippingAddress: addressFields({ firstName: 'Ana' }) })

    const { body } = await callDefault(user)

    expect(body.addressId).toBeNull()
    expect(body.address).toMatchObject({
      name: 'Ana Popescu',
      deliveryMethod: 'novapost',
      deliveryType: 'warehouse',
      divisionRef: '1835000',
    })
  })

  it('інший спосіб доставки в останньому замовленні — знімок без адреси (Q21)', async () => {
    const user = await data.user()
    await savedAddress(user.id)
    await order(user, {
      shippingAddress: { deliveryMethod: 'other', firstName: 'Ana', lastName: 'Rusu', phone: '+37360000002' },
    })

    const { body } = await callDefault(user)

    expect(body.addressId).toBeNull()
    expect(body.address).toMatchObject({ deliveryMethod: 'other', name: 'Ana Rusu', phone: '+37360000002' })
    expect(body.address.deliveryType ?? null).toBeNull()
  })

  it('самовивіз з адмінки не враховується (Q21)', async () => {
    const user = await data.user()
    const address = await savedAddress(user.id)
    await order(user, { addressId: address.id })
    const pickup = await order(user, { shippingAddress: otherAddress })
    await payload.update({
      collection: 'orders',
      id: pickup.id,
      // Для самовивозу місто й адреса обов'язкові: менеджер записує в них домовленість.
      data: {
        shippingAddress: { ...pickup.shippingAddress, deliveryMethod: 'pickup', city: 'Chisinau', address: 'Str. 1' },
      },
    })

    expect((await callDefault(user)).body.addressId).toBe(String(address.id))
  })

  it('замовлення старого формату — його знімок', async () => {
    const user = await data.user()
    // Запит старого формату прибрано (F3), але такі замовлення лишились у базі: знімок пишемо напряму.
    const old = await order(user, { shippingAddress: otherAddress })
    await payload.update({
      collection: 'orders',
      id: old.id,
      data: { shippingAddress: { ...legacyShippingSnapshot, deliveryMethod: null } } as never,
    })

    const { body } = await callDefault(user)

    expect(body.addressId).toBeNull()
    expect(body.address).toMatchObject(legacyShippingSnapshot)
    expect(body.address.deliveryMethod ?? null).toBeNull()
  })

  it('адресу з останнього замовлення видалено — знімок', async () => {
    const user = await data.user()
    const address = await savedAddress(user.id)
    await order(user, { addressId: address.id })
    await payload.delete({ collection: 'addresses', id: address.id })

    const { status, body } = await callDefault(user)

    expect(status).toBe(200)
    expect(body.addressId).toBeNull()
    expect(body.address).toMatchObject({ name: 'Ion Popescu', divisionRef: '1835000' })
  })

  it('скасоване замовлення не враховується', async () => {
    const user = await data.user()
    const kept = await savedAddress(user.id)
    const cancelled = await savedAddress(user.id)
    await order(user, { addressId: kept.id })
    const last = await order(user, { addressId: cancelled.id })
    await payload.update({ collection: 'orders', id: last.id, data: { status: 'cancelled' } })

    expect((await callDefault(user)).body.addressId).toBe(String(kept.id))
  })

  it('замовлень немає — найновіша збережена адреса', async () => {
    const user = await data.user()
    await savedAddress(user.id)
    const newest = await savedAddress(user.id)

    expect((await callDefault(user)).body.addressId).toBe(String(newest.id))
  })

  it('замовлень немає — використана пізніше переважає створену пізніше', async () => {
    const user = await data.user()
    const used = await savedAddress(user.id)
    await savedAddress(user.id)
    // lastUsedAt пише лише система: тут — напряму через Local API (overrideAccess).
    await payload.update({
      collection: 'addresses',
      id: used.id,
      data: { lastUsedAt: new Date(Date.now() + 60_000).toISOString() },
    })

    expect((await callDefault(user)).body.addressId).toBe(String(used.id))
  })

  it.each(['admin', 'manager'] as const)('?customer — %s отримує адресу вибраного клієнта (N9)', async (role) => {
    const customer = await data.user()
    const address = await savedAddress(customer.id)
    await order(customer, { addressId: address.id })
    const staff = { ...(await data.user()), roles: [role] }

    const { status, body } = await callDefault(staff, String(customer.id))

    expect(status).toBe(200)
    expect(body.addressId).toBe(String(address.id))
  })

  it('?customer — клієнт не може дізнатися чужу адресу (403), свій id дозволено', async () => {
    const owner = await data.user()
    const address = await savedAddress(owner.id)
    const stranger = await data.user()

    expect((await callDefault(stranger, String(owner.id))).status).toBe(403)
    expect((await callDefault(owner, String(owner.id))).body.addressId).toBe(String(address.id))
  })

  it('?customer — manager не бачить адрес адміністратора (404)', async () => {
    const admin = await data.user()
    await payload.update({ collection: 'users', id: admin.id, data: { roles: ['admin'] } })
    await savedAddress(admin.id)
    const manager = { ...(await data.user()), roles: ['manager'] }

    expect((await callDefault(manager, String(admin.id))).status).toBe(404)
  })

  it('чужі замовлення й адреси не потрапляють у відповідь', async () => {
    const owner = await data.user()
    const address = await savedAddress(owner.id)
    await order(owner, { addressId: address.id })
    const stranger = await data.user()

    expect((await callDefault(stranger)).body).toEqual({ addressId: null, address: null })
  })
})
