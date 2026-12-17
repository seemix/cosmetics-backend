import { errorCodeOf, errorDetailsOf, NovaPostError } from './errors'
import type {
  ListDivisionsParams,
  NovaPostCreatedShipment,
  NovaPostDivision,
  NovaPostPage,
  NovaPostSettlement,
  NovaPostShipmentDetails,
  NovaPostShipmentRequest,
  NovaPostTrackingHistory,
  SearchSettlementsParams,
} from './types'

/** Прод-API Nova Post для Молдови (нотатки N0, розд. 1). */
export const DEFAULT_NOVA_POST_API_URL = 'https://api.novapost.com/v.1.0'

/** Sandbox Nova Post: тут у розробці створюються й видаляються відправлення (Q20). */
export const DEFAULT_NOVA_POST_TEST_API_URL = 'https://api-stage.novapost.com/v.1.0'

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
  /**
   * Картка відправлення за номером ТТН (`GET /shipments?numbers[]=…`): послуги, зокрема накладений платіж,
   * та історія статусів. Містить персональні дані учасників. `null` — Nova Post не знає номера.
   */
  getShipment(number: string): Promise<NovaPostShipmentDetails | null>
  /** Створити відправлення (`POST /shipments`, статус `ReadyToShip`). Без повтору: запит не ідемпотентний. */
  createShipment(body: NovaPostShipmentRequest): Promise<NovaPostCreatedShipment>
  /** Видалити відправлення за `id` з API (`DELETE /shipments/{id}`); можливо лише до прийняття Nova Post. */
  deleteShipment(id: string | number): Promise<void>
  /** PDF маркування або накладної за номером ТТН (`GET /shipments/print`). */
  printShipment(number: string, document: NovaPostPrintDocument): Promise<Uint8Array>
}

/**
 * Що друкувати: `marking` — маркування (етикетка на посилку, розмір обирає Nova Post);
 * `waybill` — накладна A4. Окремого типу для внутрішньої накладної Молдови в API немає:
 * документація велить передавати `type=international`.
 */
export type NovaPostPrintDocument = 'marking' | 'waybill'

const PRINT_TYPES: Record<NovaPostPrintDocument, string> = { marking: 'marking', waybill: 'international' }

type Query = Record<string, string | number | boolean | Array<string | number> | undefined>

type Method = 'GET' | 'POST' | 'DELETE'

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
 * Серверний клієнт Nova Post (В28, N3, N10) на вбудованому `fetch`.
 * - JWT з `GET /clients/authorization` кешується в пам'яті до 5 хв до закінчення; на 401 — новий токен і один повтор.
 * - Заголовок `Authorization: <jwt>` без `Bearer` (з `Bearer` API відповідає 401).
 * - Тайм-аут на кожен запит; читання (GET) — один повтор на мережеву помилку й 502/503. Створення й видалення
 *   на мережеву помилку й 5xx не повторюються: відправлення могло вже створитися.
 * - 429 та інші 4xx — без повтору. Ключ і токен не потрапляють у повідомлення помилок.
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

  /** Один HTTP-запит з тайм-аутом; `retry` — один повтор на мережеву помилку й 502/503. */
  const send = async (url: string, init: { method: Method; headers: Record<string, string>; body?: string }, retry: boolean) => {
    for (let attempt = 0; ; attempt++) {
      let response: Response
      try {
        response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) })
      } catch (error) {
        if (isTimeout(error)) throw new NovaPostError('timeout')
        if (retry && attempt === 0) continue
        throw new NovaPostError('network')
      }
      if (retry && RETRY_STATUSES.has(response.status) && attempt === 0) {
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
    if (!response.ok) throw new NovaPostError(kind, response.status, errorCodeOf(body), errorDetailsOf(body))
    return body
  }

  const fetchToken = async () => {
    const url = `${baseUrl}/clients/authorization?${toSearchParams({ apiKey })}`
    const response = await send(url, { method: 'GET', headers: { Accept: 'application/json' } }, true)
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

  /** Запит з токеном; повертає відповідь як є (після повтору на 401). */
  const requestRaw = async (method: Method, path: string, query: Query, body: unknown, accept: string) => {
    if (!apiKey) throw new NovaPostError('config')
    const search = toSearchParams(query).toString()
    const url = `${baseUrl}${path}${search ? `?${search}` : ''}`

    for (let attempt = 0; ; attempt++) {
      const jwt = await getToken()
      const headers: Record<string, string> = { Authorization: jwt, Accept: accept, 'Accept-language': LANGUAGE }
      if (body !== undefined) headers['Content-Type'] = 'application/json'
      const response = await send(
        url,
        { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) },
        method === 'GET',
      )
      // 401 «Expired token» / «Invalid token»: запит відхилено до виконання — новий токен і один повтор.
      if (response.status === 401 && attempt === 0) {
        await response.body?.cancel().catch(() => {})
        if (token?.jwt === jwt) token = null
        continue
      }
      return response
    }
  }

  const request = async <T>(method: Method, path: string, query: Query = {}, body?: unknown): Promise<T> =>
    (await readJson(await requestRaw(method, path, query, body, 'application/json'), 'http')) as T

  return {
    searchSettlements: ({ textSearch, countryCodes = ['MD'], limit, page }) =>
      request('GET', '/settlements', { textSearch, countryCodes, limit, page }),

    listDivisions: ({ countryCodes = ['MD'], settlementIds, divisionCategories, statuses, prohibitedIssuance, limit, page }) =>
      request('GET', '/divisions', { countryCodes, settlementIds, divisionCategories, statuses, prohibitedIssuance, limit, page }),

    getTracking: async (numbers) => {
      if (numbers.length === 0) return []
      const body = await request<{ items?: NovaPostTrackingHistory[] }>('GET', '/shipments/tracking/history', { numbers })
      return body.items ?? []
    },

    getShipment: async (number) => {
      const body = await request<{ items?: NovaPostShipmentDetails[] }>('GET', '/shipments', { numbers: [number] })
      return body.items?.find((item) => item.number === number) ?? null
    },

    createShipment: async (shipment) => {
      const created = await request<NovaPostCreatedShipment>('POST', '/shipments', {}, shipment)
      if (!created || (typeof created.id !== 'number' && typeof created.id !== 'string') || typeof created.number !== 'string') {
        throw new NovaPostError('network', 200)
      }
      return created
    },

    deleteShipment: async (id) => {
      await request('DELETE', `/shipments/${encodeURIComponent(String(id))}`)
    },

    printShipment: async (number, document) => {
      const response = await requestRaw(
        'GET',
        '/shipments/print',
        { numbers: [number], type: PRINT_TYPES[document] },
        undefined,
        'application/pdf, application/json',
      )
      // Помилка приходить JSON-ом `{ errors }`: `readJson` кидає `NovaPostError('http', ...)`.
      if (!response.ok) await readJson(response, 'http')
      let bytes: Uint8Array
      try {
        bytes = new Uint8Array(await response.arrayBuffer())
      } catch (error) {
        if (isTimeout(error)) throw new NovaPostError('timeout')
        throw new NovaPostError('network', response.status)
      }
      // Не PDF (напр. порожня чи JSON-відповідь із 200) — віддавати браузеру нічого.
      if (bytes.length < 4 || String.fromCharCode(...bytes.subarray(0, 4)) !== '%PDF') {
        throw new NovaPostError('network', response.status)
      }
      return bytes
    },
  }
}

let defaultClient: NovaPostClient | null = null
let shipmentsClient: NovaPostClient | null = null

/** Клієнт з налаштуваннями з env (`NOVA_POST_API_KEY`, `NOVA_POST_API_URL`), один на процес. */
export function getNovaPostClient(): NovaPostClient {
  defaultClient ??= createNovaPostClient({
    apiKey: process.env.NOVA_POST_API_KEY,
    baseUrl: process.env.NOVA_POST_API_URL,
  })
  return defaultClient
}

/**
 * Клієнт для створення й видалення відправлень (N10), один на процес.
 * У продакшні (`NODE_ENV=production`) — той самий робочий ключ і адреса, що й для читання.
 * В інших середовищах — лише sandbox: `NOVA_POST_TEST_API_KEY` і `NOVA_POST_TEST_API_URL`
 * (типово `https://api-stage.novapost.com/v.1.0`), щоб робочим ключем у розробці нічого не створювалось (Q20).
 * Декларація з sandbox у трекінгу (робочий API) не знаходиться — це очікувано.
 */
export function getNovaPostShipmentsClient(): NovaPostClient {
  if (process.env.NODE_ENV === 'production') return getNovaPostClient()
  shipmentsClient ??= createNovaPostClient({
    apiKey: process.env.NOVA_POST_TEST_API_KEY,
    baseUrl: process.env.NOVA_POST_TEST_API_URL || DEFAULT_NOVA_POST_TEST_API_URL,
  })
  return shipmentsClient
}
