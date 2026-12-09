import { APIError, type PayloadRequest } from 'payload'

import { customT } from '@/i18n/labels'
import { runInTransaction } from '@/services/documents/documentLifecycle'

export const MAX_BULK_PRICE_ITEMS = 2000

export type PriceChange = { id: string; retailPrice?: number; wholesalePrice?: number }

const isPrice = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0

/** Перевіряє тіло запиту. Повертає `null`, якщо хоч один рядок неправильний. */
export const parsePriceChanges = (body: unknown): PriceChange[] | null => {
  const items = (body as { items?: unknown } | null)?.items
  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_BULK_PRICE_ITEMS) return null

  const changes: PriceChange[] = []
  for (const item of items) {
    const { id, retailPrice, wholesalePrice } = (item ?? {}) as Record<string, unknown>
    if (typeof id !== 'string' || !/^[a-f\d]{24}$/i.test(id)) return null
    if (retailPrice === undefined && wholesalePrice === undefined) return null
    if (retailPrice !== undefined && !isPrice(retailPrice)) return null
    if (wholesalePrice !== undefined && !isPrice(wholesalePrice)) return null

    changes.push({
      id,
      ...(retailPrice !== undefined && { retailPrice }),
      ...(wholesalePrice !== undefined && { wholesalePrice }),
    })
  }

  return changes
}

/**
 * Масова зміна цін в одній транзакції: або всі рядки, або жоден.
 *
 * Пише напряму через адаптер БД, а не `payload.update`: той бере за основу останню версію, тож
 * у товару з неопублікованими правками опублікував би їх або зняв товар з публікації. Тут
 * змінюються лише ціни, і в самому товарі, і в останній версії (її показує форма редагування).
 */
export const applyPriceChanges = (req: PayloadRequest, changes: PriceChange[]): Promise<number> =>
  runInTransaction(req, async () => {
    for (const { id, ...prices } of changes) {
      const updatedAt = new Date().toISOString()
      const product = await req.payload.db.updateOne({ collection: 'products', id, data: { ...prices, updatedAt }, req })
      if (!product) throw new APIError(customT(req.t)('custom:bulkPrices:notFound'), 404, undefined, true)

      const { docs } = await req.payload.db.findVersions({
        collection: 'products',
        where: { and: [{ parent: { equals: id } }, { latest: { equals: true } }] },
        limit: 1,
        req,
      })
      const latest = docs[0]
      if (!latest) continue

      const { id: versionID, ...versionData } = latest
      await req.payload.db.updateVersion({
        collection: 'products',
        id: versionID,
        versionData: { ...versionData, updatedAt, version: { ...(versionData.version as object), ...prices, updatedAt } },
        req,
      })
    }

    return changes.length
  })
