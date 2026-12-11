import type { Endpoint, PayloadRequest } from 'payload'

import { getNovaPostClient, type NovaPostClient } from '@/services/novapost/client'
import { NovaPostError } from '@/services/novapost/errors'
import type { NovaPostDivision, NovaPostDivisionCategory, NovaPostSettlement } from '@/services/novapost/types'

/**
 * Довідники Nova Post для сайту (В28, N4): `GET /api/novapost/settlements?q=` і
 * `GET /api/novapost/divisions?settlementRef=&type=&q=`. Відкриті без авторизації (гості, Q7).
 * Публічні відповіді: стабільний `code` і англійський `message`, без `req.t`.
 */

/** Мінімальна довжина пошукового рядка. */
const MIN_QUERY_LENGTH = 2
/** Довший рядок — не назва міста; обмежує ключі кешу. */
const MAX_QUERY_LENGTH = 100
const RESULTS_LIMIT = 20

/** Довідники міняються рідко (Q16). */
export const DIRECTORY_CACHE_TTL_MS = 12 * 60 * 60_000
/** Ендпоінт публічний, тож кількість записів кешу обмежена; найстаріший витісняється. */
const CACHE_MAX_ENTRIES = 500

/** Пунктів на сторінку (API приймає не більше 101). */
const DIVISIONS_PAGE_SIZE = 100
/** Запобіжник від нескінченної пагінації; у Кишиневі пунктів на три сторінки. */
const DIVISIONS_MAX_PAGES = 20

/** Які категорії пунктів входять у спосіб доставки (Q17). */
const CATEGORIES_BY_TYPE: Record<'warehouse' | 'postomat', NovaPostDivisionCategory[]> = {
  warehouse: ['PostBranch', 'CargoBranch', 'PUDO'],
  postomat: ['Postomat'],
}

export type SettlementOption = { ref: string; name: string; region: string }

export type DivisionOption = {
  ref: string
  name: string
  number: string
  address: string
  category: NovaPostDivisionCategory
}

const normalizeSpaces = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim()

/** Для порівняння: без регістру й діакритики (`Chișinău` знаходиться за `chisinau`). */
const fold = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

const toSettlement = (settlement: NovaPostSettlement): SettlementOption => ({
  ref: String(settlement.id),
  name: normalizeSpaces(settlement.name),
  region: normalizeSpaces(settlement.region?.name),
})

const toDivision = (division: NovaPostDivision): DivisionOption => ({
  ref: String(division.id),
  name: normalizeSpaces(division.name),
  number: normalizeSpaces(division.number),
  address: normalizeSpaces(division.address),
  category: division.divisionCategory,
})

/**
 * Кеш у пам'яті процесу з TTL. Зберігає проміс, тож паралельні однакові запити дають один виклик API;
 * невдалий виклик з кешу прибирається.
 */
const createCache = (now: () => number) => {
  const entries = new Map<string, { value: Promise<unknown>; expiresAt: number }>()

  return <T>(key: string, load: () => Promise<T>): Promise<T> => {
    const hit = entries.get(key)
    if (hit && now() < hit.expiresAt) return hit.value as Promise<T>

    entries.delete(key)
    if (entries.size >= CACHE_MAX_ENTRIES) entries.delete(entries.keys().next().value as string)

    const value = load()
    const entry = { value, expiresAt: now() + DIRECTORY_CACHE_TTL_MS }
    entries.set(key, entry)
    value.catch(() => {
      if (entries.get(key) === entry) entries.delete(key)
    })

    return value
  }
}

const invalidParams = (fields: string[]) =>
  Response.json(
    { code: 'INVALID_PARAMS', message: `Invalid parameters: ${fields.join(', ')}`, fields },
    { status: 400 },
  )

/** Помилка Nova Post (зокрема 429) → 502 із загальним текстом; подробиці лише в лозі. */
const failure = (req: PayloadRequest, error: unknown): Response => {
  if (!(error instanceof NovaPostError)) throw error

  req.payload.logger.error({ err: error, msg: 'Nova Post directory request failed' })
  return Response.json(
    { code: 'NOVA_POST_UNAVAILABLE', message: 'Nova Post is temporarily unavailable' },
    { status: 502 },
  )
}

const param = (req: PayloadRequest, name: string) => normalizeSpaces(req.searchParams.get(name))

type Options = {
  /** Підміна клієнта в тестах; типово спільний клієнт з env. */
  getClient?: () => NovaPostClient
  now?: () => number
}

/** Кеш свій у кожного набору ендпоінтів. */
export const createNovaPostEndpoints = ({ getClient = getNovaPostClient, now = Date.now }: Options = {}) => {
  const cached = createCache(now)

  const settlements: Endpoint = {
    path: '/novapost/settlements',
    method: 'get',
    handler: async (req: PayloadRequest): Promise<Response> => {
      const q = param(req, 'q')
      if (q.length < MIN_QUERY_LENGTH || q.length > MAX_QUERY_LENGTH) return invalidParams(['q'])

      try {
        const items = await cached(`settlements:${q.toLowerCase()}`, async () => {
          const page = await getClient().searchSettlements({ textSearch: q, countryCodes: ['MD'], limit: RESULTS_LIMIT })
          return page.items.slice(0, RESULTS_LIMIT).map(toSettlement)
        })

        return Response.json({ items })
      } catch (error) {
        return failure(req, error)
      }
    },
  }

  /** Усі пункти населеного пункту: текстового пошуку в `/divisions` немає, тож `q` фільтруємо самі. */
  const loadDivisions = async (settlementRef: string, categories: NovaPostDivisionCategory[]) => {
    const found: NovaPostDivision[] = []

    for (let page = 1; page <= DIVISIONS_MAX_PAGES; page++) {
      const result = await getClient().listDivisions({
        countryCodes: ['MD'],
        settlementIds: [settlementRef],
        divisionCategories: categories,
        statuses: ['Working'],
        prohibitedIssuance: false,
        limit: DIVISIONS_PAGE_SIZE,
        page,
      })
      found.push(...result.items)
      if (page >= result.last_page) break
    }

    return found.filter((division) => !division.prohibitedIssuance).map(toDivision)
  }

  const divisions: Endpoint = {
    path: '/novapost/divisions',
    method: 'get',
    handler: async (req: PayloadRequest): Promise<Response> => {
      const settlementRef = param(req, 'settlementRef')
      const type = param(req, 'type')
      const q = param(req, 'q')

      const invalid: string[] = []
      if (!/^\d{1,12}$/.test(settlementRef)) invalid.push('settlementRef')
      if (type !== 'warehouse' && type !== 'postomat') invalid.push('type')
      // `q` необов'язковий: без нього — перші пункти списку.
      if (q && (q.length < MIN_QUERY_LENGTH || q.length > MAX_QUERY_LENGTH)) invalid.push('q')
      if (invalid.length > 0) return invalidParams(invalid)

      try {
        const all = await cached(`divisions:${settlementRef}:${type}`, () =>
          loadDivisions(settlementRef, CATEGORIES_BY_TYPE[type as keyof typeof CATEGORIES_BY_TYPE]),
        )
        const needle = fold(q)
        const items = needle
          ? all.filter((d) => fold(`${d.name} ${d.number} ${d.address}`).includes(needle))
          : all

        return Response.json({ items: items.slice(0, RESULTS_LIMIT) })
      } catch (error) {
        return failure(req, error)
      }
    },
  }

  return [settlements, divisions]
}

export const novaPostEndpoints = createNovaPostEndpoints()
