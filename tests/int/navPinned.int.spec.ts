import { createLocalReq, getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { navPinnedEndpoints } from '@/endpoints/navPinned'
import config from '@/payload.config'

let payload: Payload

const admin = { id: '0123456789abcdef01234501', roles: ['admin'], collection: 'users' }
const manager = { id: '0123456789abcdef01234502', roles: ['manager'], collection: 'users' }
const customer = { id: '0123456789abcdef01234503', roles: ['customer'], collection: 'users' }

const call = async (path: string, user?: object, body?: unknown) => {
  const req = await createLocalReq({ user: user as never }, payload)
  req.json = async () => body
  const endpoint = navPinnedEndpoints.find((item) => item.path === path)!
  const response = await endpoint.handler(req)

  return { status: response.status, body: await response.json() }
}

const pinned = async (user: object) => (await call('/nav/pinned', user)).body.pinnedItems

describe('закріплені пункти бічного меню', () => {
  const cleanup = () =>
    payload.db.deleteMany({ collection: 'payload-preferences', where: { key: { equals: 'nav-pinned' } } })

  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    await cleanup()
  })

  afterAll(cleanup)

  it('закріплення зберігаються в БД окремо для кожного користувача', async () => {
    await call('/nav/pin', admin, { slug: 'orders', type: 'collection' })
    await call('/nav/pin', admin, { slug: 'products', type: 'collection' })
    await call('/nav/pin', admin, { slug: 'orders', type: 'collection' })

    expect(await pinned(admin)).toEqual([
      { slug: 'orders', type: 'collection', order: 0 },
      { slug: 'products', type: 'collection', order: 1 },
    ])
    expect(await pinned(manager)).toEqual([])
  })

  it('зміна порядку й відкріплення', async () => {
    await call('/nav/reorder', admin, {
      items: [
        { slug: 'products', type: 'collection', order: 1 },
        { slug: 'orders', type: 'collection', order: 0 },
      ],
    })
    expect((await pinned(admin)).map((item: { slug: string }) => item.slug)).toEqual(['products', 'orders'])

    await call('/nav/unpin', admin, { slug: 'products', type: 'collection' })
    expect(await pinned(admin)).toEqual([{ slug: 'orders', type: 'collection', order: 0 }])
  })

  it('без входу — 401, покупцю — 403, хибне тіло — 400', async () => {
    expect((await call('/nav/pinned')).status).toBe(401)
    expect((await call('/nav/pin', customer, { slug: 'orders', type: 'collection' })).status).toBe(403)
    expect((await call('/nav/pin', admin, { slug: 'orders', type: 'other' })).status).toBe(400)
    expect((await call('/nav/reorder', admin, { items: 'orders' })).status).toBe(400)
  })
})
