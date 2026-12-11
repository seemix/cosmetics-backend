// @vitest-environment node
import type { Endpoint, PayloadRequest } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import { createNovaPostEndpoints, DIRECTORY_CACHE_TTL_MS } from '@/endpoints/novapost'
import { createNovaPostClient } from '@/services/novapost/client'

/** N4 (В28): довідкові ендпоінти Nova Post. Мережі й бази немає: `fetch` підмінений, ключ вигаданий. */

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const page = (items: unknown[], current = 1, last = 1) => ({
  current_page: current,
  last_page: last,
  per_page: 100,
  total: items.length,
  items,
})

const division = (id: number, extra: Record<string, unknown> = {}) => ({
  id,
  name: `Chișinău ${id}`,
  number: `2000/${id}`,
  address: `MD-2000, Chișinău, strada Test, ${id}`,
  divisionCategory: 'PostBranch',
  status: 'Working',
  prohibitedIssuance: false,
  responsiblePerson: 'Не для сайту',
  ...extra,
})

const setup = (handler: (url: URL) => Response) => {
  let time = 1_800_000_000_000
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
  const [settlements, divisions] = createNovaPostEndpoints({ getClient: () => client, now: () => time })
  const logError = vi.fn()

  const call = async (endpoint: Endpoint, query: Record<string, string>) => {
    const req = {
      user: null,
      payload: { logger: { error: logError } },
      searchParams: new URLSearchParams(query),
    } as unknown as PayloadRequest
    const response = (await endpoint.handler(req)) as Response
    return { status: response.status, body: await response.json() }
  }

  return {
    calls,
    logError,
    settlements: (query: Record<string, string>) => call(settlements, query),
    divisions: (query: Record<string, string>) => call(divisions, query),
    advance: (ms: number) => {
      time += ms
    },
  }
}

describe('N4: GET /novapost/settlements', () => {
  it('гість отримує лише потрібні поля; завжди MD і ліміт 20', async () => {
    const api = setup(() =>
      json(200, page([{ id: 175133, name: 'Chișinău', region: { id: 1, name: 'Chișinău' }, externalId: 'x' }])),
    )

    const response = await api.settlements({ q: ' Кишинев ' })

    expect(response).toEqual({
      status: 200,
      body: { items: [{ ref: '175133', name: 'Chișinău', region: 'Chișinău' }] },
    })
    expect(api.calls[0].pathname).toBe('/v.1.0/settlements')
    expect(api.calls[0].searchParams.get('textSearch')).toBe('Кишинев')
    expect(api.calls[0].searchParams.getAll('countryCodes[]')).toEqual(['MD'])
    expect(api.calls[0].searchParams.get('limit')).toBe('20')
  })

  it.each([{}, { q: '' }, { q: 'a' }, { q: ' a ' }, { q: 'a'.repeat(101) }] as Record<string, string>[])(
    'невалідний q %j — 400 без запиту до API',
    async (query) => {
      const api = setup(() => json(200, page([])))

      const response = await api.settlements(query)

      expect(response.status).toBe(400)
      expect(response.body).toMatchObject({ code: 'INVALID_PARAMS', fields: ['q'] })
      expect(api.calls).toHaveLength(0)
    },
  )

  it('другий однаковий запит — з кешу; після TTL — знову до API', async () => {
    const api = setup(() => json(200, page([{ id: 1, name: 'Bălți' }])))

    const first = await api.settlements({ q: 'Balti' })
    const second = await api.settlements({ q: 'balti' })
    expect(second).toEqual(first)
    expect(api.calls).toHaveLength(1)

    api.advance(DIRECTORY_CACHE_TTL_MS + 1)
    await api.settlements({ q: 'Balti' })
    expect(api.calls).toHaveLength(2)
  })

  it('429 від Nova Post — 502 із загальним текстом, помилка не кешується', async () => {
    let fail = true
    const api = setup(() =>
      fail ? json(429, { errors: { message: 'Too Many Attempts' } }) : json(200, page([{ id: 1, name: 'Bălți' }])),
    )

    expect(await api.settlements({ q: 'Balti' })).toEqual({
      status: 502,
      body: { code: 'NOVA_POST_UNAVAILABLE', message: 'Nova Post is temporarily unavailable' },
    })
    expect(api.logError).toHaveBeenCalledTimes(1)

    fail = false
    expect((await api.settlements({ q: 'Balti' })).status).toBe(200)
    expect(api.calls).toHaveLength(2)
  })
})

describe('N4: GET /novapost/divisions', () => {
  it.each([
    ['warehouse', ['PostBranch', 'CargoBranch', 'PUDO']],
    ['postomat', ['Postomat']],
  ])('type=%s — категорії %j, лише Working без prohibitedIssuance', async (type, categories) => {
    const api = setup(() => json(200, page([])))

    await api.divisions({ settlementRef: '175133', type })

    const params = api.calls[0].searchParams
    expect(params.getAll('countryCodes[]')).toEqual(['MD'])
    expect(params.getAll('settlementIds[]')).toEqual(['175133'])
    expect(params.getAll('divisionCategories[]')).toEqual(categories)
    expect(params.getAll('statuses[]')).toEqual(['Working'])
    expect(params.get('prohibitedIssuance')).toBe('false')
  })

  it('віддає лише потрібні поля, нормалізує пробіли, відсіює заборонені до видачі', async () => {
    const api = setup(() =>
      json(
        200,
        page([
          division(5, { name: 'Poștomat nr.2186  Chișinău', divisionCategory: 'Postomat' }),
          division(6, { prohibitedIssuance: true }),
        ]),
      ),
    )

    const response = await api.divisions({ settlementRef: '175133', type: 'postomat' })

    expect(response.body).toEqual({
      items: [
        {
          ref: '5',
          name: 'Poștomat nr.2186 Chișinău',
          number: '2000/5',
          address: 'MD-2000, Chișinău, strada Test, 5',
          category: 'Postomat',
        },
      ],
    })
  })

  it('q шукає по всіх сторінках без регістру й діакритики; кеш спільний для різних q', async () => {
    const api = setup((url) => {
      const current = Number(url.searchParams.get('page'))
      return current === 1
        ? json(200, page(Array.from({ length: 30 }, (_, i) => division(i + 1)), 1, 2))
        : json(200, page([division(500, { address: 'strada Ștefan cel Mare, 1' })], 2, 2))
    })
    const base = { settlementRef: '175133', type: 'warehouse' }

    const all = await api.divisions(base)
    expect(all.body.items).toHaveLength(20)
    expect(api.calls).toHaveLength(2)

    const byAddress = await api.divisions({ ...base, q: 'stefan CEL' })
    expect(byAddress.body.items.map((d: { ref: string }) => d.ref)).toEqual(['500'])

    const byNumber = await api.divisions({ ...base, q: '2000/500' })
    expect(byNumber.body.items).toHaveLength(1)
    expect(api.calls).toHaveLength(2)
  })

  it.each([
    [{ type: 'warehouse' }, ['settlementRef']],
    [{ settlementRef: 'abc', type: 'warehouse' }, ['settlementRef']],
    [{ settlementRef: '175133' }, ['type']],
    [{ settlementRef: '175133', type: 'courier' }, ['type']],
    [{ settlementRef: '175133', type: 'warehouse', q: 'a' }, ['q']],
  ] as [Record<string, string>, string[]][])('невалідні параметри %j — 400', async (query, fields) => {
    const api = setup(() => json(200, page([])))

    const response = await api.divisions(query)

    expect(response.status).toBe(400)
    expect(response.body).toMatchObject({ code: 'INVALID_PARAMS', fields })
    expect(api.calls).toHaveLength(0)
  })

  it('помилка API — 502, наступний запит іде до API знову', async () => {
    const api = setup(() => json(500, {}))
    const query = { settlementRef: '175133', type: 'warehouse' }

    expect((await api.divisions(query)).status).toBe(502)
    expect((await api.divisions(query)).status).toBe(502)
    expect(api.calls).toHaveLength(2)
  })
})
