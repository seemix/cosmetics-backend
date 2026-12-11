// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

import { createNovaPostClient } from '@/services/novapost/client'
import { NovaPostError } from '@/services/novapost/errors'

/** N3 (В28): клієнт Nova Post. Мережі немає: `fetch` підмінений, ключ вигаданий. */

const API_KEY = 'test-key-0000000000000000000000000000'
const BASE = 'https://np.test/v.1.0'

/** JWT з `exp` через `ttlSec` від `nowMs` (підпис не перевіряється). */
const makeJwt = (nowMs: number, ttlSec = 3600, n = 1) => {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${part({ alg: 'HS256' })}.${part({ iat: Math.floor(nowMs / 1000), exp: Math.floor(nowMs / 1000) + ttlSec, n })}.sig`
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const page = (items: unknown[]) => ({ current_page: 1, last_page: 1, per_page: 15, total: items.length, items })

type Handler = (url: URL, init: RequestInit) => Response | Promise<Response>

/**
 * Підміна fetch: авторизація видає нові токени (jwt-1, jwt-2…), решту запитів обробляє `handler`.
 * Повертає клієнт і журнал викликів.
 */
const setup = (handler: Handler, options: { now?: () => number; timeoutMs?: number; apiKey?: string } = {}) => {
  const now = options.now ?? (() => 1_800_000_000_000)
  let issued = 0
  const calls: Array<{ url: URL; headers: Record<string, string> }> = []
  const fetchMock = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input))
    calls.push({ url, headers: { ...(init.headers as Record<string, string>) } })
    if (url.pathname.endsWith('/clients/authorization')) return json(200, { jwt: makeJwt(now(), 3600, ++issued) })
    return handler(url, init)
  })
  const client = createNovaPostClient({
    apiKey: options.apiKey ?? API_KEY,
    baseUrl: `${BASE}/`,
    fetch: fetchMock as unknown as typeof fetch,
    now,
    timeoutMs: options.timeoutMs,
  })
  const authCalls = () => calls.filter((c) => c.url.pathname.endsWith('/clients/authorization'))
  const apiCalls = () => calls.filter((c) => !c.url.pathname.endsWith('/clients/authorization'))
  return { client, calls, authCalls, apiCalls, fetchMock }
}

const caught = async (promise: Promise<unknown>) => {
  try {
    await promise
  } catch (error) {
    return error as NovaPostError
  }
  throw new Error('Очікувалась помилка')
}

describe('N3: клієнт Nova Post', () => {
  it('токен береться один раз і передається без Bearer; мова ro; країна MD', async () => {
    const { client, authCalls, apiCalls } = setup(() => json(200, page([{ id: 175133, name: 'Chișinău' }])))

    const first = await client.searchSettlements({ textSearch: 'Кишинев' })
    await client.searchSettlements({ textSearch: 'Balti' })

    expect(first.items[0]).toMatchObject({ id: 175133, name: 'Chișinău' })
    expect(authCalls()).toHaveLength(1)
    expect(authCalls()[0].url.searchParams.get('apiKey')).toBe(API_KEY)

    const [call] = apiCalls()
    expect(call.url.origin + call.url.pathname).toBe(`${BASE}/settlements`)
    expect(call.url.searchParams.get('textSearch')).toBe('Кишинев')
    expect(call.url.searchParams.getAll('countryCodes[]')).toEqual(['MD'])
    expect(call.headers.Authorization).toMatch(/^[\w-]+\.[\w-]+\.sig$/)
    expect(call.headers.Authorization.startsWith('Bearer')).toBe(false)
    expect(call.headers['Accept-language']).toBe('ro')
    expect(apiCalls()[1].headers.Authorization).toBe(call.headers.Authorization)
  })

  it('паралельні виклики чекають один запит токена', async () => {
    const { client, authCalls } = setup(() => json(200, page([])))
    await Promise.all([
      client.searchSettlements({ textSearch: 'a' }),
      client.listDivisions({ settlementIds: [1] }),
      client.getTracking(['SHMD7952188063']),
    ])
    expect(authCalls()).toHaveLength(1)
  })

  it('токен оновлюється за 5 хв до закінчення години', async () => {
    let time = 1_800_000_000_000
    const { client, authCalls } = setup(() => json(200, page([])), { now: () => time })

    await client.searchSettlements({ textSearch: 'a' })
    time += 54 * 60_000
    await client.searchSettlements({ textSearch: 'a' })
    expect(authCalls()).toHaveLength(1)

    time += 2 * 60_000 // 56 хв: лишилось менше 5 хв
    await client.searchSettlements({ textSearch: 'a' })
    expect(authCalls()).toHaveLength(2)
  })

  it('401 «Expired token» — новий токен і один повтор', async () => {
    let rejected = 0
    const { client, authCalls, apiCalls } = setup(() =>
      rejected++ === 0 ? json(401, { errors: { token: 'Expired token' } }) : json(200, page([])),
    )

    await client.listDivisions({ settlementIds: [175133] })
    expect(authCalls()).toHaveLength(2)
    expect(apiCalls()).toHaveLength(2)
    expect(apiCalls()[0].headers.Authorization).not.toBe(apiCalls()[1].headers.Authorization)
  })

  it('повторний 401 — помилка без третьої спроби', async () => {
    const { client, apiCalls } = setup(() => json(401, { errors: { token: 'Invalid token' } }))
    const error = await caught(client.searchSettlements({ textSearch: 'a' }))
    expect(error).toBeInstanceOf(NovaPostError)
    expect(error.status).toBe(401)
    expect(apiCalls()).toHaveLength(2)
  })

  it.each([400, 404, 422, 429])('%i — без повтору, статус і код з тіла', async (status) => {
    const { client, apiCalls } = setup(() => json(status, { errors: { errorMessage: 'not_found' } }))
    const error = await caught(client.getTracking(['SHMD0000000000']))
    expect(error).toBeInstanceOf(NovaPostError)
    expect(error).toMatchObject({ kind: 'http', status, code: 'not_found' })
    expect(apiCalls()).toHaveLength(1)
  })

  it.each([502, 503])('%i — один повтор', async (status) => {
    let n = 0
    const { client, apiCalls } = setup(() => (n++ === 0 ? json(status, { errors: { error: 'timeout error' } }) : json(200, page([]))))
    await client.searchSettlements({ textSearch: 'a' })
    expect(apiCalls()).toHaveLength(2)

    const failing = setup(() => json(status, {}))
    const error = await caught(failing.client.searchSettlements({ textSearch: 'a' }))
    expect(error).toMatchObject({ kind: 'http', status })
    expect(failing.apiCalls()).toHaveLength(2)
  })

  it('мережева помилка — один повтор', async () => {
    let n = 0
    const { client, apiCalls } = setup(() => {
      if (n++ === 0) throw new TypeError('fetch failed')
      return json(200, page([]))
    })
    await client.searchSettlements({ textSearch: 'a' })
    expect(apiCalls()).toHaveLength(2)

    const failing = setup(() => {
      throw new TypeError('fetch failed')
    })
    const error = await caught(failing.client.searchSettlements({ textSearch: 'a' }))
    expect(error).toMatchObject({ kind: 'network', status: 0 })
    expect(failing.apiCalls()).toHaveLength(2)
  })

  it('тайм-аут — помилка timeout без повтору', async () => {
    const hang: Handler = (_url, init) =>
      new Promise((_, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason))
      })
    const { client, apiCalls } = setup(hang, { timeoutMs: 30 })
    const error = await caught(client.searchSettlements({ textSearch: 'a' }))
    expect(error).toMatchObject({ kind: 'timeout' })
    expect(apiCalls()).toHaveLength(1)
  })

  it('без ключа — помилка конфігурації при виклику, без запитів', async () => {
    const { client, fetchMock } = setup(() => json(200, page([])), { apiKey: '' })
    const error = await caught(client.searchSettlements({ textSearch: 'a' }))
    expect(error).toMatchObject({ kind: 'config' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('невдала авторизація — помилка auth; ключ і токен не потрапляють у повідомлення', async () => {
    const fetchMock = vi.fn(async () => json(422, { errors: { apiKey: 'Jwt creation is not allowed' } }))
    const client = createNovaPostClient({ apiKey: API_KEY, baseUrl: BASE, fetch: fetchMock as unknown as typeof fetch })
    const error = await caught(client.searchSettlements({ textSearch: 'a' }))
    expect(error).toMatchObject({ kind: 'auth', status: 422 })
    expect(error.message).not.toContain(API_KEY)
    expect(error.message).not.toContain('apiKey=')

    const { client: other } = setup(() => json(500, {}))
    const httpError = await caught(other.searchSettlements({ textSearch: 'a' }))
    expect(httpError.message).not.toContain(API_KEY)
    expect(httpError.message).not.toMatch(/\.sig/)
  })

  it('listDivisions передає фільтри масивами', async () => {
    const { client, apiCalls } = setup(() => json(200, page([])))
    await client.listDivisions({
      settlementIds: [175133],
      divisionCategories: ['PostBranch', 'CargoBranch', 'PUDO'],
      prohibitedIssuance: false,
      limit: 100,
    })
    const { url } = apiCalls()[0]
    expect(url.pathname).toBe('/v.1.0/divisions')
    expect(url.searchParams.getAll('countryCodes[]')).toEqual(['MD'])
    expect(url.searchParams.getAll('settlementIds[]')).toEqual(['175133'])
    expect(url.searchParams.getAll('divisionCategories[]')).toEqual(['PostBranch', 'CargoBranch', 'PUDO'])
    expect(url.searchParams.get('prohibitedIssuance')).toBe('false')
    expect(url.searchParams.get('limit')).toBe('100')
  })

  it('getTracking: історія за номерами; порожній список — без запиту', async () => {
    const history = {
      number: 'SHMD7952188063',
      history_tracking: [{ code: 9, code_name: 'Livrat', country_code: 'MD', settlement: 'Chișinău', date: '2026-12-10 12:00:00' }],
    }
    const { client, apiCalls, fetchMock } = setup(() => json(200, { items: [history] }))

    expect(await client.getTracking([])).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()

    const items = await client.getTracking(['SHMD7952188063', 'SHMD0000000001'])
    expect(items).toEqual([history])
    const { url } = apiCalls()[0]
    expect(url.pathname).toBe('/v.1.0/shipments/tracking/history')
    expect(url.searchParams.getAll('numbers[]')).toEqual(['SHMD7952188063', 'SHMD0000000001'])
  })
})
