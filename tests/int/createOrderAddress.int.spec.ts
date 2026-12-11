import { getPayload, type Payload } from 'payload'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import config from '@/payload.config'

import { TestData } from './helpers/fixtures'
import { callCreateOrder, loadOrder, shippingAddress as legacyAddress, silenceSideEffects } from './helpers/orderCall'

/** N5 (В28): адреса доставки в `POST /orders/create` — addressId, новий формат, старий формат, saveAddress. */

let payload: Payload
let data: TestData
let productId: string

const idOf = (value: unknown) => String(typeof value === 'object' && value ? (value as { id: unknown }).id : value)

const warehouseInput = (extra: Record<string, unknown> = {}) => ({
  firstName: 'Ion',
  lastName: 'Popescu',
  phone: '+37360000001',
  email: 'ion@example.test',
  deliveryType: 'warehouse',
  settlement: { ref: '175133', name: 'Chișinău', region: 'Chișinău' },
  division: { ref: '1835000', number: '2001/1', name: 'Oficiu nr.1', category: 'CargoBranch', address: 'str. Test 1' },
  ...extra,
})

const courierInput = (extra: Record<string, unknown> = {}) => ({
  firstName: 'Ana',
  lastName: 'Rusu',
  phone: '+37360000002',
  deliveryType: 'courier',
  settlement: { ref: '175133', name: 'Chișinău' },
  street: 'bd. Decebal',
  house: '91',
  apartment: '12',
  ...extra,
})

const addresses: Array<string | number> = []

/** Адреса клієнта, створена системою. */
const savedAddress = async (customer: string, body: Record<string, unknown> = warehouseInput()) => {
  const { email: _email, ...fields } = body
  const doc = await payload.create({ collection: 'addresses', data: { ...fields, customer } as never })
  addresses.push(doc.id)
  return doc
}

const items = () => [{ product: productId, quantity: 1 }]

const countAddresses = async (customer: string) =>
  (await payload.count({ collection: 'addresses', where: { customer: { equals: customer } } })).totalDocs

describe('createOrder: адреса Nova Post (N5)', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    data = new TestData(payload)
    silenceSideEffects(payload)
    const brand = await data.brand()
    productId = (await data.product({ brand: brand.id, retailPrice: 100 })).id
  })

  afterEach(async () => {
    vi.mocked(payload.sendEmail).mockClear()
    // Замовлення прибираються в afterAll; адреса з `sourceAddress` видаляється без перешкод.
    for (const id of addresses.splice(0)) await payload.delete({ collection: 'addresses', id }).catch(() => {})
  })

  afterAll(async () => {
    await data.cleanup()
    vi.restoreAllMocks()
  })

  describe('addressId', () => {
    it('власна адреса: знімок, sourceAddress, email з акаунта, lastUsedAt', async () => {
      const user = await data.user()
      const address = await savedAddress(user.id)
      expect(address.lastUsedAt ?? null).toBeNull()

      const { status, body } = await callCreateOrder(payload, { user, body: { items: items(), addressId: address.id } })

      expect(status).toBe(201)
      expect(body).not.toHaveProperty('addressSaved')
      const order = await loadOrder(payload, data, body.order.id)
      expect(idOf(order.sourceAddress)).toBe(String(address.id))
      expect(order.shippingAddress).toMatchObject({
        name: 'Ion Popescu',
        phone: '+37360000001',
        email: user.email,
        deliveryMethod: 'novapost',
        deliveryType: 'warehouse',
        country: 'MD',
        settlementRef: '175133',
        settlementName: 'Chișinău',
        divisionRef: '1835000',
        divisionNumber: '2001/1',
        divisionName: 'Oficiu nr.1',
        divisionCategory: 'CargoBranch',
        city: 'Chișinău',
        address: 'Oficiu nr.1, №2001/1, str. Test 1',
      })

      const touched = await payload.findByID({ collection: 'addresses', id: address.id })
      expect(touched.lastUsedAt).toBeTruthy()
    })

    it('чужа адреса — 404, замовлення не створюється', async () => {
      const owner = await data.user()
      const stranger = await data.user()
      const address = await savedAddress(owner.id)
      const before = (await payload.count({ collection: 'orders' })).totalDocs

      const { status, body } = await callCreateOrder(payload, {
        user: stranger,
        body: { items: items(), addressId: address.id },
      })

      expect(status).toBe(404)
      expect(body.code).toBe('ADDRESS_NOT_FOUND')
      expect((await payload.count({ collection: 'orders' })).totalDocs).toBe(before)
      const untouched = await payload.findByID({ collection: 'addresses', id: address.id })
      expect(untouched.lastUsedAt ?? null).toBeNull()
    })

    it('гість з addressId — 404', async () => {
      const owner = await data.user()
      const address = await savedAddress(owner.id)

      const { status } = await callCreateOrder(payload, { body: { items: items(), addressId: address.id } })
      expect(status).toBe(404)
    })

    it('некоректний addressId — 404', async () => {
      const user = await data.user()
      const { status } = await callCreateOrder(payload, { user, body: { items: items(), addressId: 'not-an-id' } })
      expect(status).toBe(404)
    })
  })

  describe('новий формат shippingAddress', () => {
    it('гість, відділення: знімок і читабельний рядок, без sourceAddress', async () => {
      const { status, body } = await callCreateOrder(payload, {
        body: { items: items(), shippingAddress: warehouseInput() },
      })

      expect(status).toBe(201)
      const order = await loadOrder(payload, data, body.order.id)
      expect(order.sourceAddress ?? null).toBeNull()
      expect(order.shippingAddress).toMatchObject({
        name: 'Ion Popescu',
        email: 'ion@example.test',
        deliveryType: 'warehouse',
        divisionRef: '1835000',
        city: 'Chișinău',
        address: 'Oficiu nr.1, №2001/1, str. Test 1',
      })
      expect(payload.sendEmail).toHaveBeenCalledTimes(1)
      expect(vi.mocked(payload.sendEmail).mock.calls[0][0]).toMatchObject({ to: 'ion@example.test' })
    })

    it('кур’єр: вулиця й будинок у знімку, полів пункту немає', async () => {
      const user = await data.user()
      const { status, body } = await callCreateOrder(payload, {
        user,
        body: { items: items(), shippingAddress: courierInput() },
      })

      expect(status).toBe(201)
      const order = await loadOrder(payload, data, body.order.id)
      expect(order.shippingAddress).toMatchObject({
        deliveryType: 'courier',
        email: user.email,
        street: 'bd. Decebal',
        house: '91',
        apartment: '12',
        city: 'Chișinău',
        address: 'bd. Decebal 91, 12',
      })
      expect(order.shippingAddress?.divisionRef ?? null).toBeNull()
    })

    it('невалідна адреса — 400 з переліком полів, замовлення не створюється', async () => {
      const before = (await payload.count({ collection: 'orders' })).totalDocs
      const invalid = [
        [warehouseInput({ division: { name: 'X', category: 'PostBranch' } }), ['division.ref']],
        [warehouseInput({ deliveryType: 'postomat' }), ['division.category']],
        [warehouseInput({ deliveryType: 'pickup' }), ['deliveryType']],
        [warehouseInput({ deliveryMethod: 'pickup' }), ['deliveryMethod']],
        [{ deliveryMethod: 'other', firstName: 'Ana', email: 'a@example.test' }, ['lastName', 'phone']],
        [courierInput({ house: '  ' }), ['house', 'email']],
        [warehouseInput({ settlement: { name: 'Chișinău' }, phone: { $ne: null } }), ['phone', 'settlement.ref']],
      ] as const

      for (const [shippingAddress, fields] of invalid) {
        const { status, body } = await callCreateOrder(payload, { body: { items: items(), shippingAddress } })
        expect(status).toBe(400)
        expect(body.code).toBe('INVALID_SHIPPING_ADDRESS')
        expect([...body.fields].sort()).toEqual([...fields].sort())
      }
      expect((await payload.count({ collection: 'orders' })).totalDocs).toBe(before)
    })
  })

  describe('інший спосіб доставки (Q21)', () => {
    const otherInput = (extra: Record<string, unknown> = {}) => ({
      deliveryMethod: 'other',
      firstName: 'Ana',
      lastName: 'Rusu',
      phone: '+37360000002',
      email: 'ana@example.test',
      ...extra,
    })

    it('гість: лише отримувач і контакти, поля Nova Post порожні, лист без адреси', async () => {
      const { status, body } = await callCreateOrder(payload, {
        body: {
          items: items(),
          // Поля Nova Post разом з `other` не потрапляють у знімок.
          shippingAddress: otherInput({ deliveryType: 'warehouse', settlement: { ref: '1', name: 'X' } }),
          comment: 'Таксі до Бєльц',
        },
      })

      expect(status).toBe(201)
      const order = await loadOrder(payload, data, body.order.id)
      expect(order.shippingAddress).toMatchObject({
        deliveryMethod: 'other',
        name: 'Ana Rusu',
        phone: '+37360000002',
        email: 'ana@example.test',
      })
      for (const key of ['deliveryType', 'settlementRef', 'divisionRef', 'city', 'address'] as const) {
        expect(order.shippingAddress?.[key] ?? null).toBeNull()
      }
      expect(order.comment).toBe('Таксі до Бєльц')
      expect(order.sourceAddress ?? null).toBeNull()
      expect(payload.sendEmail).toHaveBeenCalledTimes(1)
    })

    it('saveAddress ігнорується: адреса не створюється, addressSaved: false', async () => {
      const user = await data.user()
      const { status, body } = await callCreateOrder(payload, {
        user,
        body: { items: items(), shippingAddress: otherInput({ email: undefined }), saveAddress: true },
      })

      expect(status).toBe(201)
      expect(body.addressSaved).toBe(false)
      expect(await countAddresses(user.id)).toBe(0)
      const order = await loadOrder(payload, data, body.order.id)
      expect(order.shippingAddress).toMatchObject({ deliveryMethod: 'other', email: user.email })
    })

    it('Nova Post явним deliveryMethod — як без нього', async () => {
      const { status, body } = await callCreateOrder(payload, {
        body: { items: items(), shippingAddress: warehouseInput({ deliveryMethod: 'novapost' }) },
      })

      expect(status).toBe(201)
      const order = await loadOrder(payload, data, body.order.id)
      expect(order.shippingAddress).toMatchObject({ deliveryMethod: 'novapost', deliveryType: 'warehouse' })
    })
  })

  describe('старий формат shippingAddress', () => {
    it('працює як раніше: поля Nova Post порожні, зайві поля не потрапляють у знімок', async () => {
      const { status, body } = await callCreateOrder(payload, {
        body: { items: items(), shippingAddress: { ...legacyAddress, divisionRef: 'spoofed' } },
      })

      expect(status).toBe(201)
      const order = await loadOrder(payload, data, body.order.id)
      expect(order.shippingAddress).toMatchObject(legacyAddress)
      expect(order.shippingAddress?.deliveryMethod ?? null).toBeNull()
      expect(order.shippingAddress?.deliveryType ?? null).toBeNull()
      expect(order.shippingAddress?.divisionRef ?? null).toBeNull()
      expect(order.sourceAddress ?? null).toBeNull()
    })
  })

  describe('saveAddress', () => {
    it('зберігає нову адресу клієнту й прив’язує її до замовлення', async () => {
      const user = await data.user()
      const { status, body } = await callCreateOrder(payload, {
        user,
        body: { items: items(), shippingAddress: warehouseInput({ label: 'Дім' }), saveAddress: true },
      })

      expect(status).toBe(201)
      expect(body.addressSaved).toBe(true)
      const order = await loadOrder(payload, data, body.order.id)
      const sourceId = idOf(order.sourceAddress)
      addresses.push(sourceId)

      const saved = await payload.findByID({ collection: 'addresses', id: sourceId })
      expect(idOf(saved.customer)).toBe(String(user.id))
      expect(saved).toMatchObject({ label: 'Дім', firstName: 'Ion', deliveryType: 'warehouse' })
      expect(saved.division).toMatchObject({ ref: '1835000', category: 'CargoBranch' })
      expect(saved.lastUsedAt).toBeTruthy()
    })

    it('при ліміті трьох адрес замовлення створюється, addressSaved: false', async () => {
      const user = await data.user()
      for (let i = 0; i < 3; i++) await savedAddress(user.id)

      const { status, body } = await callCreateOrder(payload, {
        user,
        body: { items: items(), shippingAddress: courierInput(), saveAddress: true },
      })

      expect(status).toBe(201)
      expect(body.addressSaved).toBe(false)
      expect(await countAddresses(user.id)).toBe(3)

      const order = await loadOrder(payload, data, body.order.id)
      expect(order.sourceAddress ?? null).toBeNull()
      expect(order.shippingAddress).toMatchObject({ deliveryType: 'courier', street: 'bd. Decebal' })
      // Повторна спроба транзакції не дублює замовлення й лист.
      expect(payload.sendEmail).toHaveBeenCalledTimes(1)
    })

    it('гість не зберігає адресу: addressSaved: false', async () => {
      const { status, body } = await callCreateOrder(payload, {
        body: { items: items(), shippingAddress: warehouseInput(), saveAddress: true },
      })

      expect(status).toBe(201)
      expect(body.addressSaved).toBe(false)
      await loadOrder(payload, data, body.order.id)
    })
  })
})
