import * as deepl from 'deepl-node'
import { createLocalReq, getPayload, type Payload } from 'payload'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { translateFieldEndpoints } from '@/endpoints/translateField'
import { down, up } from '@/migrations/20261228_100000_localize_product_description'
import config from '@/payload.config'
import { translateLexical } from '@/services/translation/lexical'

import { TestData } from './helpers/fixtures'

let payload: Payload
let data: TestData

const text = (value: string, format = 0) => ({
  type: 'text', version: 1, detail: 0, format, mode: 'normal', style: '', text: value,
})
const block = (type: string, children: unknown[], extra = {}) => ({
  type, version: 1, direction: 'ltr', format: '', indent: 0, ...extra, children,
})
const richText = (...children: unknown[]) => ({ root: block('root', children) })

const link = (children: unknown[]) => block('link', children, { id: 'l1', fields: { linkType: 'custom', url: 'https://a.test' } })

describe('translateLexical', () => {
  it('зберігає структуру, виділення й посилання, навіть якщо порядок слів змінився', async () => {
    const source = richText(
      block('heading', [text('Крем & гель')], { tag: 'h2' }),
      block('paragraph', [text('Наш '), text('лучший', 1), text(' '), link([text('крем')])]),
      block('list', [block('listitem', [text('раз'), { type: 'linebreak', version: 1 }, text('два', 2)])]),
      { type: 'horizontalrule', version: 1 },
      block('paragraph', [text('100 / 50')]),
      block('paragraph', []),
    )
    const sent: string[] = []
    const result = await translateLexical(source, async (texts) => {
      sent.push(...texts)
      return ['Cremă &amp; gel', '<x i="1">Crema</x> noastră <x i="0">cea mai bună</x>', 'unu', '<x i="0">doi</x>']
    })

    expect(sent).toEqual([
      'Крем &amp; гель',
      'Наш <x i="0">лучший</x> <x i="1">крем</x>',
      'раз',
      '<x i="0">два</x>',
    ])
    expect(result).toEqual(
      richText(
        block('heading', [text('Cremă & gel')], { tag: 'h2' }),
        block('paragraph', [link([text('Crema')]), text(' noastră '), text('cea mai bună', 1)]),
        block('list', [block('listitem', [text('unu'), { type: 'linebreak', version: 1 }, text('doi', 2)])]),
        { type: 'horizontalrule', version: 1 },
        block('paragraph', [text('100 / 50')]),
        block('paragraph', []),
      ),
    )
  })
})

describe('переклад поля через /api/translate-field', () => {
  let productId: string
  const translateText = () => vi.mocked(deepl.Translator.prototype.translateText)

  const call = async (method: 'get' | 'post', query: Record<string, string>, roles: string[] | null = ['manager']) => {
    const user = roles ? ({ id: '0'.repeat(24), collection: 'users', roles } as never) : undefined
    const req = await createLocalReq({ user }, payload)
    Object.assign(req, { searchParams: new URLSearchParams({ collection: 'products', id: productId, ...query }) })
    const endpoint = translateFieldEndpoints.find((item) => item.method === method)!
    const response = await endpoint.handler(req)
    return { status: response.status, body: await response.json() }
  }

  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    data = new TestData(payload)
  })

  beforeEach(async () => {
    vi.spyOn(deepl.Translator.prototype, 'translateText').mockImplementation(
      (async (texts: string[]) => texts.map((item) => ({ text: `RO:${item}` }))) as never,
    )
    const brand = await data.brand()
    productId = (await data.product({ brand: brand.id, retailPrice: 100, subtitle: 'Русский' })).id
    await payload.update({
      collection: 'products',
      id: productId,
      locale: 'ru',
      data: { description: richText(block('paragraph', [text('Описание', 1)])) as never },
    })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  afterAll(() => data.cleanup())

  const read = (locale: 'ru' | 'ro') =>
    payload.findByID({ collection: 'products', id: productId, locale, fallbackLocale: false, depth: 0 })

  it('збереження товару нічого не перекладає', async () => {
    const ro = await read('ro')
    expect(ro.subtitle ?? null).toBeNull()
    expect(ro.description ?? null).toBeNull()
    expect(translateText()).not.toHaveBeenCalled()
  })

  it('GET каже, чи є текст іншою мовою, без звернення до DeepL', async () => {
    expect(await call('get', { field: 'subtitle', to: 'ro' })).toEqual({ status: 200, body: { from: 'ru' } })
    expect(await call('get', { field: 'subtitle', to: 'ru' })).toEqual({ status: 200, body: { from: null } })
    expect(await call('get', { field: 'shortDescription', to: 'ro' })).toEqual({ status: 200, body: { from: null } })
    expect(translateText()).not.toHaveBeenCalled()
  })

  it('POST повертає переклад і не змінює товар', async () => {
    expect((await call('post', { field: 'subtitle', to: 'ro' })).body).toEqual({ from: 'ru', value: 'RO:Русский' })

    const { body } = await call('post', { field: 'description', to: 'ro' })
    expect(body.value.root.children[0].children).toEqual([text('RO:', 0), text('Описание', 1)])
    expect(translateText()).toHaveBeenLastCalledWith(['<x i="0">Описание</x>'], 'ru', 'ro', { tagHandling: 'xml' })

    expect((await read('ro')).subtitle ?? null).toBeNull()
  })

  it('відмовляє без ролі, з чужим полем, без джерела, без ключа й при збої DeepL', async () => {
    vi.spyOn(payload.logger, 'warn').mockImplementation(() => {})
    vi.spyOn(payload.logger, 'error').mockImplementation(() => {})
    const query = { field: 'subtitle', to: 'ro' }

    expect((await call('post', query, null)).status).toBe(401)
    expect((await call('post', query, ['customer'])).status).toBe(403)
    expect((await call('post', { ...query, field: 'title' })).status).toBe(400)
    expect((await call('post', { ...query, to: 'de' })).status).toBe(400)
    expect((await call('post', { ...query, collection: 'nope' })).status).toBe(400)
    expect((await call('post', { ...query, field: 'shortDescription' })).status).toBe(404)

    translateText().mockRejectedValueOnce(new Error('quota'))
    expect((await call('post', query)).status).toBe(502)

    vi.stubEnv('DEEPL_KEY', '')
    expect((await call('post', query)).status).toBe(503)
  })

  it('кнопку мають усі локалізовані текстові поля, і лише вони', () => {
    const withButton: string[] = []
    const localizedFields: string[] = []
    for (const { slug, flattenedFields } of payload.config.collections) {
      for (const field of flattenedFields) {
        if (!['text', 'textarea', 'richText'].includes(field.type)) continue
        const components = (field.admin as { components?: { Label?: unknown } } | undefined)?.components
        if (components?.Label === '@/components/TranslatableLabel#TranslatableLabel') withButton.push(`${slug}.${field.name}`)
        if ('localized' in field && field.localized) localizedFields.push(`${slug}.${field.name}`)
      }
    }

    expect(withButton).toEqual(expect.arrayContaining(['categories.title', 'brands.description', 'pages.content', 'posts.excerpt']))
    expect(withButton.sort()).toEqual(localizedFields.sort())
  })

  it('перекладає поле колекції без чернеток', async () => {
    const brand = await data.brand()
    await payload.update({
      collection: 'brands',
      id: brand.id,
      locale: 'ru',
      data: { description: richText(block('paragraph', [text('Бренд')])) as never },
    })

    const { status, body } = await call('post', { collection: 'brands', id: brand.id, field: 'description', to: 'ro' })
    expect(status).toBe(200)
    expect(body.value.root.children[0].children).toEqual([text('RO:Бренд')])
  })

  it('міграція переносить старий опис у ru (товар і версії), повторний запуск нічого не псує', async () => {
    const args = { payload, req: {} as never, session: undefined }
    const products = payload.db.collections.products.collection
    const versions = payload.db.versions.products.collection
    const before = (await read('ru')).description

    await down(args)
    const raw = await products.findOne({ slug: (await read('ru')).slug })
    expect(raw?.description).toHaveProperty('root')
    expect(await versions.countDocuments({ 'version.description.root': { $exists: true } })).toBeGreaterThan(0)

    await up(args)
    await up(args)
    expect((await read('ru')).description).toEqual(before)
    expect((await read('ro')).description ?? null).toBeNull()
    expect(await versions.countDocuments({ 'version.description.root': { $exists: true } })).toBe(0)
  })
})
