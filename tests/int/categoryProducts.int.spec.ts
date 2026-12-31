import { createLocalReq, getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { getProductsByCategory } from '@/collections/Products/endpoints/getProductsByCategory'
import config from '@/payload.config'

import { TestData } from './helpers/fixtures'

let payload: Payload
let data: TestData

const tag = `cat-${Date.now()}`
const categories: string[] = []
const products: Record<string, string> = {}

const newCategory = async (name: string, parent?: string) => {
  const doc = await payload.create({
    collection: 'categories',
    locale: 'ru',
    data: { title: name, slug: `${tag}-${name}`, parent },
  })
  categories.push(String(doc.id))
  return String(doc.id)
}

const newProduct = async (name: string, brand: string, ids: string[]) => {
  const doc = await data.product({ brand, retailPrice: 100 })
  await payload.update({ collection: 'products', id: doc.id, data: { categories: ids } })
  products[name] = String(doc.id)
}

const open = async (name: string, query: Record<string, string> = {}) => {
  const req = await createLocalReq({}, payload)
  req.locale = 'ru'
  Object.assign(req, { routeParams: { slug: `${tag}-${name}` }, query })
  const body = await ((await getProductsByCategory.handler(req)) as Response).json()
  return {
    ids: body.products.map((product: { id: string }) => product.id).sort(),
    crumbs: body.categories?.map((category: { title: string }) => category.title),
    pagination: body.pagination,
  }
}

const idsOf = (...names: string[]) => names.map((name) => products[name]).sort()

describe('products-category: товари підкатегорій', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    data = new TestData(payload)
    const brand = String((await data.brand()).id)

    const hair = await newCategory('hair')
    const combs = await newCategory('combs', hair)
    const wooden = await newCategory('wooden', combs)
    const beard = await newCategory('beard')
    await newCategory('empty')

    await newProduct('comb', brand, [combs])
    await newProduct('wooden', brand, [wooden])
    // Перша категорія товару — чужа: breadcrumbs мають бути від відкритої сторінки.
    await newProduct('both', brand, [beard, combs, wooden])
    await newProduct('beard', brand, [beard])
  })

  afterAll(async () => {
    await data.cleanup()
    for (const id of categories.reverse()) await payload.delete({ collection: 'categories', id })
  })

  it('верхня категорія показує товари всіх рівнів без дублів', async () => {
    const result = await open('hair')
    expect(result.ids).toEqual(idsOf('comb', 'wooden', 'both'))
    expect(result.crumbs).toEqual(['hair'])
  })

  it('підкатегорія не показує товарів сусідніх категорій', async () => {
    const combs = await open('combs')
    expect(combs.ids).toEqual(idsOf('comb', 'wooden', 'both'))
    expect(combs.crumbs).toEqual(['hair', 'combs'])
    expect((await open('wooden')).ids).toEqual(idsOf('wooden', 'both'))
    expect((await open('beard')).ids).toEqual(idsOf('beard', 'both'))
  })

  it('пагінація рахує товари підкатегорій', async () => {
    const { ids, pagination } = await open('hair', { limit: '2', page: '2' })
    expect(ids).toHaveLength(1)
    expect(pagination).toMatchObject({ page: 2, totalPages: 2, totalDocs: 3 })
  })

  it('порожня категорія', async () => {
    expect((await open('empty')).ids).toEqual([])
  })
})
