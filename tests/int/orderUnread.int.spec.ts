import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { markOrderRead } from '@/collections/Orders/endpoints/markOrderRead'
import config from '@/payload.config'

import { makeRequest, TestData } from './helpers/fixtures'
import { callCreateOrder, loadOrder, shippingAddress, silenceSideEffects } from './helpers/orderCall'

let payload: Payload
let data: TestData

describe('непрочитані замовлення', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    data = new TestData(payload)
    silenceSideEffects(payload)
  })

  afterAll(async () => {
    await data.cleanup()
    vi.restoreAllMocks()
  })

  const webOrder = async () => {
    const brand = await data.brand()
    const product = await data.product({ brand: brand.id, retailPrice: 100 })
    const { body } = await callCreateOrder(payload, {
      body: { items: [{ product: product.id, quantity: 1 }], shippingAddress },
    })
    return loadOrder(payload, data, body.order.id)
  }

  const markRead = async (id: string, user?: unknown) => {
    const req = makeRequest(payload, { user, body: {} })
    req.routeParams = { id }
    return (await markOrderRead.handler(req)) as Response
  }

  it('замовлення сайту створюється непрочитаним', async () => {
    expect((await webOrder()).unread).toBe(true)
  })

  it('персонал знімає позначку, а updatedAt не змінюється', async () => {
    const order = await webOrder()

    const response = await markRead(String(order.id), { id: 'staff', collection: 'users', roles: ['manager'] })
    const after = await payload.findByID({ collection: 'orders', id: order.id, depth: 0 })

    expect(response.status).toBe(200)
    expect(after.unread).toBe(false)
    expect(after.updatedAt).toBe(order.updatedAt)
    expect(after.items).toHaveLength(1)
  })

  it('клієнт і гість позначку зняти не можуть', async () => {
    const order = await webOrder()
    const customer = await data.user()

    expect((await markRead(String(order.id), customer)).status).toBe(403)
    expect((await markRead(String(order.id))).status).toBe(403)
    expect((await payload.findByID({ collection: 'orders', id: order.id, depth: 0 })).unread).toBe(true)
  })

  it('звичайне оновлення замовлення не змінює позначку', async () => {
    const order = await webOrder()

    await payload.update({ collection: 'orders', id: order.id, data: { comment: 'x', unread: false } })

    expect((await payload.findByID({ collection: 'orders', id: order.id, depth: 0 })).unread).toBe(true)
  })
})
