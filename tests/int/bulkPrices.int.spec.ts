import { createLocalReq, getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { buildChanges } from '@/collections/Products/components/BulkPrices/priceEdits'
import { bulkUpdatePrices } from '@/collections/Products/endpoints/bulkUpdatePrices'
import config from '@/payload.config'

import { TestData } from './helpers/fixtures'

let payload: Payload
let data: TestData
let brandId: string

const newProduct = async () => String((await data.product({ brand: brandId, retailPrice: 100, wholesalePrice: 80 })).id)

const call = async (body: unknown, roles: Array<'admin' | 'manager'> = ['admin']) => {
  const req = await createLocalReq({ user: { id: 'u', roles, collection: 'users' } as never }, payload)
  req.json = async () => body
  const response = await bulkUpdatePrices.handler(req)

  return { status: response.status, body: await response.json() }
}

const read = (id: string, draft = false) => payload.findByID({ collection: 'products', id, draft, depth: 0 })

describe('масове редагування цін', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    data = new TestData(payload)
    brandId = String((await data.brand()).id)
  })

  afterAll(async () => {
    await data.cleanup()
  })

  it('змінює лише передані ціни кількох товарів', async () => {
    const [first, second] = [await newProduct(), await newProduct()]

    const result = await call({ items: [{ id: first, retailPrice: 150.5 }, { id: second, wholesalePrice: 70 }] })

    expect(result).toEqual({ status: 200, body: { updated: 2 } })
    expect(await read(first)).toMatchObject({ retailPrice: 150.5, wholesalePrice: 80, _status: 'published' })
    expect(await read(second)).toMatchObject({ retailPrice: 100, wholesalePrice: 70, _status: 'published' })
    expect(await read(first, true)).toMatchObject({ retailPrice: 150.5, wholesalePrice: 80 })
  })

  it('не публікує чернетку з неопублікованими правками і не знімає товар з публікації', async () => {
    const id = await newProduct()
    await payload.update({ collection: 'products', id, draft: true, data: { title: 'Чернетка назви' } })
    const publishedTitle = (await read(id)).title

    await call({ items: [{ id, retailPrice: 200 }] })

    expect(await read(id)).toMatchObject({ title: publishedTitle, retailPrice: 200, _status: 'published' })
    expect(await read(id, true)).toMatchObject({ title: 'Чернетка назви', retailPrice: 200, _status: 'draft' })
  })

  it('відкочує всі зміни, якщо одного товару немає', async () => {
    const id = await newProduct()

    await expect(
      call({ items: [{ id, retailPrice: 300 }, { id: '000000000000000000000000', retailPrice: 1 }] }),
    ).rejects.toMatchObject({ status: 404 })
    expect((await read(id)).retailPrice).toBe(100)
  })

  it('відхиляє неправильні дані й не-admin', async () => {
    const id = await newProduct()

    for (const items of [[], [{ id }], [{ id, retailPrice: -1 }], [{ id, wholesalePrice: '5' }]]) {
      expect((await call({ items })).status).toBe(400)
    }
    expect((await call({ items: [{ id, retailPrice: 1 }] }, ['manager'])).status).toBe(403)
    expect((await read(id)).retailPrice).toBe(100)
  })

  it('форма надсилає лише змінені ціни', () => {
    const rows = [{ id: 'a', retailPrice: 100, wholesalePrice: null }, { id: 'b', retailPrice: 50, wholesalePrice: 40 }]

    expect(buildChanges(rows, { a: { retailPrice: '100', wholesalePrice: '90,5' }, b: { retailPrice: '50.00' } })).toEqual({
      items: [{ id: 'a', wholesalePrice: 90.5 }],
      invalid: false,
    })
    expect(buildChanges(rows, { b: { wholesalePrice: '' } }).invalid).toBe(true)
    expect(buildChanges(rows, { b: { retailPrice: '-1' } }).invalid).toBe(true)
  })
})
