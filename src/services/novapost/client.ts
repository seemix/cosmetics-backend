import { errorCodeOf, NovaPostError } from './errors'
import type {
  ListDivisionsParams,
  NovaPostDivision,
  NovaPostPage,
  NovaPostSettlement,
  NovaPostTrackingHistory,
  SearchSettlementsParams,
} from './types'

/** Прод-API Nova Post для Молдови (нотатки N0, розд. 1). */
export const DEFAULT_NOVA_POST_API_URL = 'https://api.novapost.com/v.1.0'

/** Скільки чекаємо на відповідь Nova Post, мс. */
export const NOVA_POST_TIMEOUT_MS = 10_000

/** JWT живе годину; оновлюємо за 5 хв до кінця. */
const TOKEN_TTL_MS = 60 * 60_000
const TOKEN_REFRESH_MARGIN_MS = 5 * 60_000

/** Мова назв у відповідях: російської в API немає (Q18). */
const LANGUAGE = 'ro'

/** Статуси, на які робимо один повтор (нотатки N0, розд. 7): 502 «timeout error», 503. */
const RETRY_STATUSES = new Set([502, 503])

export type NovaPostClientOptions = {
  apiKey?: string
  baseUrl?: string
  timeoutMs?: number
  /** Підміна `fetch` у тестах. */
  fetch?: typeof fetch
  /** Поточний час, мс (для тестів кешу токена). */
  now?: () => number
}

export type NovaPostClient = {
  searchSettlements(params: SearchSettlementsParams): Promise<NovaPostPage<NovaPostSettlement>>
  listDivisions(params: ListDivisionsParams): Promise<NovaPostPage<NovaPostDivision>>
  /** Історія статусів за номерами ТТН; без персональних даних отримувача. Порожній список — без запиту. */
  getTracking(numbers: string[]): Promise<NovaPostTrackingHistory[]>
}

type Query = Record<string, string | number | boolean | Array<string | number> | undefined>

/** Масиви — у форматі API `key[]=a&key[]=b`. */
const toSearchParams = (query: Query) => {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue
    if (Array.isArray(value)) for (const item of value) params.append(`${key}[]`, String(item))
    else params.append(key, String(value))
  }
  return params
}

/** Час закінчення JWT з поля `exp`; якщо не прочитався — година від `now`. */
const tokenExpiry = (jwt: string, now: number) => {
  try {
    const payload = JSON.parse(Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString('utf8')) as { exp?: unknown }
    if (typeof payload.exp === 'number' && payload.exp * 1000 > now) return payload.exp * 1000
  } catch {
    // Непрозорий токен: беремо задокументовану годину.
  }
  return now + TOKEN_TTL_MS
}

const isTimeout = (error: unknown) =>
  error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')

/**
 * Серверний клієнт Nova Post (В28, N3) на вбудованому `fetch`.
 * - JWT з `GET /clients/authorization` кешується в пам'яті до 5 хв до закінчення; на 401 — новий токен і один повтор.
 * - Заголовок `Authorization: <jwt>` без `Bearer` (з `Bearer` API відповідає 401).
 * - Тайм-аут на кожен запит; один повтор на мережеву помилку й 502/503; 429 та інші 4xx — без повтору.
 * - Ключ і токен не потрапляють у повідомлення помилок.
 * Без ключа клієнт створюється, а кожен виклик кидає `NovaPostError('config')`.
 */
export function createNovaPostClient(options: NovaPostClientOptions = {}): NovaPostClient {
  const apiKey = options.apiKey?.trim() ?? ''
  const baseUrl = (options.baseUrl?.trim() || DEFAULT_NOVA_POST_API_URL).replace(/\/+$/, '')
  const timeoutMs = options.timeoutMs ?? NOVA_POST_TIMEOUT_MS
  const fetchImpl = options.fetch ?? ((input, init) => fetch(input, init))
  const now = options.now ?? Date.now

  let token: { jwt: string; expiresAt: number } | null = null
  /** Один запит токена на всі паралельні виклики. */
  let pendingToken: Promise<string> | null = null

  /** Один HTTP-запит з тайм-аутом і повтором на мережеву помилку й 502/503. */
  const send = async (url: string, headers: Record<string, string>) => {
    for (let attempt = 0; ; attempt++) {
      let response: Response
      try {
        response = await fetchImpl(url, { method: 'GET', headers, signal: AbortSignal.timeout(timeoutMs) })
      } catch (error) {
        if (isTimeout(error)) throw new NovaPostError('timeout')
        if (attempt === 0) continue
        throw new NovaPostError('network')
      }
      if (RETRY_STATUSES.has(response.status) && attempt === 0) {
        await response.body?.cancel().catch(() => {})
        continue
      }
      return response
    }
  }

  const readJson = async (response: Response, kind: 'auth' | 'http') => {
    let body: unknown
    try {
      body = await response.json()
    } catch (error) {
      if (isTimeout(error)) throw new NovaPostError('timeout')
      if (response.ok) throw new NovaPostError('network', response.status)
      body = undefined
    }
    if (!response.ok) throw new NovaPostError(kind, response.status, errorCodeOf(body))
    return body
  }

  const fetchToken = async () => {
    const url = `${baseUrl}/clients/authorization?${toSearchParams({ apiKey })}`
    const response = await send(url, { Accept: 'application/json' })
    const body = (await readJson(response, 'auth')) as { jwt?: unknown }
    if (typeof body?.jwt !== 'string' || !body.jwt) throw new NovaPostError('auth', response.status)
    token = { jwt: body.jwt, expiresAt: tokenExpiry(body.jwt, now()) }
    return body.jwt
  }

  const getToken = async () => {
    if (token && now() < token.expiresAt - TOKEN_REFRESH_MARGIN_MS) return token.jwt
    pendingToken ??= fetchToken().finally(() => {
      pendingToken = null
    })
    return pendingToken
  }

  const get = async <T>(path: string, query: Query): Promise<T> => {
    if (!apiKey) throw new NovaPostError('config')
    const url = `${baseUrl}${path}?${toSearchParams(query)}`

    for (let attempt = 0; ; attempt++) {
      const jwt = await getToken()
      const response = await send(url, { Authorization: jwt, Accept: 'application/json', 'Accept-language': LANGUAGE })
      // 401 «Expired token» / «Invalid token»: токен відкликаний раніше за `exp` — новий і один повтор.
      if (response.status === 401 && attempt === 0) {
        await response.body?.cancel().catch(() => {})
        if (token?.jwt === jwt) token = null
        continue
      }
      return (await readJson(response, 'http')) as T
    }
  }

  return {
    searchSettlements: ({ textSearch, countryCodes = ['MD'], limit, page }) =>
      get('/settlements', { textSearch, countryCodes, limit, page }),

    listDivisions: ({ countryCodes = ['MD'], settlementIds, divisionCategories, statuses, prohibitedIssuance, limit, page }) =>
      get('/divisions', { countryCodes, settlementIds, divisionCategories, statuses, prohibitedIssuance, limit, page }),

    getTracking: async (numbers) => {
      if (numbers.length === 0) return []
      const body = await get<{ items?: NovaPostTrackingHistory[] }>('/shipments/tracking/history', { numbers })
      return body.items ?? []
    },
  }
}

let defaultClient: NovaPostClient | null = null

/** Клієнт з налаштуваннями з env (`NOVA_POST_API_KEY`, `NOVA_POST_API_URL`), один на процес. */
export function getNovaPostClient(): NovaPostClient {
  defaultClient ??= createNovaPostClient({
    apiKey: process.env.NOVA_POST_API_KEY,
    baseUrl: process.env.NOVA_POST_API_URL,
  })
  return defaultClient
}
