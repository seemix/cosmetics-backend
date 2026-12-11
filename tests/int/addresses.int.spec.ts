// @vitest-environment node
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '@/payload.config'

import { TestData } from './helpers/fixtures'
import { silenceSideEffects } from './helpers/orderCall'
import type { AuthUser } from './helpers/stock'

/** N1 (В28): колекція адрес — поля Nova Post, власник адреси й доступ (Q14). */

let payload: Payload
let data: TestData
let admin: AuthUser
let manager: AuthUser
let otherManager: AuthUser
let customer: AuthUser
let otherCustomer: AuthUser

const created: Array<string | number> = []

const idOf = (value: unknown) => String(typeof value === 'object' && value ? (value as { id: unknown }).id : value)

const makeUser = async (roles: Array<'admin' | 'manager' | 'customer'>): Promise<AuthUser> => {
  const user = await data.user()
  const updated = await payload.update({ collection: 'users', id: user.id, data: { roles } as never })
  return { ...updated, collection: 'users' } as AuthUser
}

const warehouseAddress = (extra: Record<string, unknown> = {}) => ({
  firstName: 'Ion',
  lastName: 'Popescu',
  phone: '+37360000000',
  deliveryType: 'warehouse',
  settlement: { ref: '175133', name: 'Chișinău', region: 'Chisinau' },
  division: { ref: '1835000', number: '2001/1', name: 'Oficiu nr.1 Chișinău', category: 'PostBranch', address: 'str. Test 1' },
  ...extra,
})

const courierAddress = (extra: Record<string, unknown> = {}) => ({
  firstName: 'Ion',
  lastName: 'Popescu',
  phone: '+37360000000',
  deliveryType: 'courier',
  settlement: { ref: '175133', name: 'Chișinău' },
  street: 'bd. Decebal',
  house: '91',
  apartment: '12',
  ...extra,
})

/** Створення від імені користувача з перевіркою доступу (як REST). */
const createAs = async (user: AuthUser, body: Record<string, unknown>) => {
  const doc = await payload.create({ collection: 'addresses', data: body as never, user, overrideAccess: false })
  created.push(doc.id)
  return doc
}

/** Адреса клієнта, створена системою (без перевірки доступу). */
const addressOf = async (owner: AuthUser, body = warehouseAddress()) => {
  const doc = await payload.create({ collection: 'addresses', data: { ...body, customer: owner.id } as never })
  created.push(doc.id)
  return doc
}

const errorMessages = async (promise: Promise<unknown>) => {
  try {
    await promise
  } catch (error) {
    const e = error as { data?: { errors?: Array<{ path: string; message: string }> }; message: string }
    return e.data?.errors ?? [{ path: '', message: e.message }]
  }
  throw new Error('Очікувалась помилка')
}

describe('N1: колекція addresses', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    data = new TestData(payload)
    silenceSideEffects(payload)

    admin = await makeUser(['admin'])
    // Manager із роллю customer: плагінний хук прив'язав би адресу до нього самого.
    manager = await makeUser(['manager', 'customer'])
    otherManager = await makeUser(['manager'])
    customer = await makeUser(['customer'])
    otherCustomer = await makeUser(['customer'])
  })

  afterAll(async () => {
    for (const id of created) await payload.delete({ collection: 'addresses', id }).catch(() => {})
    await data.cleanup()
  })

  describe('власник адреси', () => {
    it('клієнт створює адресу лише на себе, навіть якщо вказав іншого', async () => {
      const doc = await createAs(customer, { ...warehouseAddress(), customer: otherCustomer.id })
      expect(idOf(doc.customer)).toBe(String(customer.id))
    })

    it('клієнт не може перенести свою адресу на іншого', async () => {
      const doc = await addressOf(customer)
      const updated = await payload.update({
        collection: 'addresses',
        id: doc.id,
        data: { customer: otherCustomer.id } as never,
        user: customer,
        overrideAccess: false,
      })
      expect(idOf(updated.customer)).toBe(String(customer.id))
    })

    it('manager (навіть з роллю customer) створює адресу на клієнта', async () => {
      const doc = await createAs(manager, { ...warehouseAddress(), customer: customer.id })
      expect(idOf(doc.customer)).toBe(String(customer.id))
    })

    it('manager не може створити адресу на іншого менеджера чи admin', async () => {
      for (const target of [otherManager, admin]) {
        const errors = await errorMessages(createAs(manager, { ...warehouseAddress(), customer: target.id }))
        expect(errors.map((e) => e.path)).toContain('customer')
      }
    })

    it('admin створює адресу на будь-кого', async () => {
      const doc = await createAs(admin, { ...warehouseAddress(), customer: otherManager.id })
      expect(idOf(doc.customer)).toBe(String(otherManager.id))
    })

    it('гість не створює адресу', async () => {
      await expect(
        payload.create({ collection: 'addresses', data: warehouseAddress() as never, overrideAccess: false }),
      ).rejects.toThrow()
    })
  })

  describe('доступ (Q14)', () => {
    it('клієнт бачить лише свої адреси', async () => {
      const mine = await addressOf(customer)
      const foreign = await addressOf(otherCustomer)

      const { docs } = await payload.find({ collection: 'addresses', user: customer, overrideAccess: false, limit: 100 })
      const ids = docs.map((d) => String(d.id))
      expect(ids).toContain(String(mine.id))
      expect(ids).not.toContain(String(foreign.id))
      expect(docs.every((d) => idOf(d.customer) === String(customer.id))).toBe(true)

      await expect(
        payload.findByID({ collection: 'addresses', id: foreign.id, user: customer, overrideAccess: false }),
      ).rejects.toThrow()
    })

    it('клієнт не змінює й не видаляє чужу адресу', async () => {
      const foreign = await addressOf(otherCustomer)
      await expect(
        payload.update({ collection: 'addresses', id: foreign.id, data: { label: 'x' }, user: customer, overrideAccess: false }),
      ).rejects.toThrow()
      await expect(
        payload.delete({ collection: 'addresses', id: foreign.id, user: customer, overrideAccess: false }),
      ).rejects.toThrow()
    })

    it('клієнт видаляє свою адресу', async () => {
      const mine = await addressOf(customer)
      await payload.delete({ collection: 'addresses', id: mine.id, user: customer, overrideAccess: false })
      const left = await payload.count({ collection: 'addresses', where: { id: { equals: mine.id } } })
      expect(left.totalDocs).toBe(0)
    })

    it('manager читає й змінює адреси клієнтів, але не адреси персоналу', async () => {
      const client = await addressOf(customer)
      const staff = await addressOf(otherManager)

      const { docs } = await payload.find({ collection: 'addresses', user: manager, overrideAccess: false, limit: 500 })
      const ids = docs.map((d) => String(d.id))
      expect(ids).toContain(String(client.id))
      expect(ids).not.toContain(String(staff.id))

      const updated = await payload.update({
        collection: 'addresses',
        id: client.id,
        data: { label: 'Дом' },
        user: manager,
        overrideAccess: false,
      })
      expect(updated.label).toBe('Дом')

      await expect(
        payload.update({ collection: 'addresses', id: staff.id, data: { label: 'x' }, user: manager, overrideAccess: false }),
      ).rejects.toThrow()
    })

    it('manager не видаляє адресу клієнта; admin видаляє', async () => {
      const client = await addressOf(customer)
      await expect(
        payload.delete({ collection: 'addresses', id: client.id, user: manager, overrideAccess: false }),
      ).rejects.toThrow()
      await payload.delete({ collection: 'addresses', id: client.id, user: admin, overrideAccess: false })
    })
  })

  describe('поля за способом доставки', () => {
    it('відділення без пункту Nova Post не зберігається', async () => {
      const errors = await errorMessages(createAs(customer, warehouseAddress({ division: { name: '', ref: '', category: null } })))
      const paths = errors.map((e) => e.path)
      expect(paths).toEqual(expect.arrayContaining(['division.ref', 'division.name', 'division.category']))
    })

    it('категорія пункту має відповідати способу доставки', async () => {
      const errors = await errorMessages(
        createAs(customer, warehouseAddress({ deliveryType: 'postomat' })), // пункт PostBranch
      )
      expect(errors.map((e) => e.path)).toContain('division.category')

      const cargo = await createAs(
        customer,
        warehouseAddress({ division: { ref: '2', name: 'Oficiu de mărfuri', category: 'CargoBranch' } }),
      )
      expect(cargo.division?.category).toBe('CargoBranch')
    })

    it("кур'єр без вулиці й будинку не зберігається", async () => {
      const errors = await errorMessages(createAs(customer, courierAddress({ street: '', house: ' ' })))
      expect(errors.map((e) => e.path)).toEqual(expect.arrayContaining(['street', 'house']))
    })

    it('населений пункт обов’язковий', async () => {
      const errors = await errorMessages(createAs(customer, warehouseAddress({ settlement: { name: '', ref: '' } })))
      expect(errors.map((e) => e.path)).toEqual(expect.arrayContaining(['settlement.name', 'settlement.ref']))
    })

    it("зміна способу на кур'єра прибирає пункт, і навпаки", async () => {
      const doc = await createAs(customer, warehouseAddress())
      const courier = await payload.update({
        collection: 'addresses',
        id: doc.id,
        data: { deliveryType: 'courier', street: 'bd. Decebal', house: '91' } as never,
        user: customer,
        overrideAccess: false,
      })
      expect(courier.division?.ref ?? null).toBeNull()
      expect(courier.street).toBe('bd. Decebal')

      const back = await payload.update({
        collection: 'addresses',
        id: doc.id,
        data: warehouseAddress() as never,
        user: customer,
        overrideAccess: false,
      })
      expect(back.street ?? null).toBeNull()
      expect(back.house ?? null).toBeNull()
      expect(back.division?.ref).toBe('1835000')
    })

    it('країна за замовчуванням MD, інша не приймається', async () => {
      const doc = await createAs(customer, warehouseAddress())
      expect(doc.country).toBe('MD')
      await expect(createAs(customer, warehouseAddress({ country: 'UA' }))).rejects.toThrow()
    })

    it('заголовок адреси складається з назви, міста й пункту', async () => {
      const named = await createAs(customer, warehouseAddress({ label: 'Дом' }))
      expect(named.displayName).toBe('Дом: Chișinău, Oficiu nr.1 Chișinău')

      const courier = await createAs(customer, courierAddress())
      expect(courier.displayName).toBe('Chișinău, bd. Decebal 91, 12')
    })
  })
})
