import type { BasePayload } from 'payload'

/** Мова контенту товарів за мовою інтерфейсу; для `en` лишається мова за замовчуванням. */
const CONTENT_LOCALES = new Set(['ru', 'ro'])

export const relationId = (value: unknown): string | null =>
  value && typeof value === 'object' ? String((value as { id?: unknown }).id ?? '') || null : value ? String(value) : null

/** Назви й артикули товарів одним запитом: списки читають документи з `depth: 0`. */
export const findProductNames = async (payload: BasePayload, language: string, products: unknown[]) => {
  const ids = [...new Set(products.map(relationId).filter((id): id is string => Boolean(id)))]
  const names = new Map<string, { title: string; article: string }>()
  if (ids.length === 0) return names

  const { docs } = await payload.find({
    collection: 'products',
    where: { id: { in: ids } },
    select: { title: true, article: true },
    depth: 0,
    limit: ids.length,
    pagination: false,
    ...(CONTENT_LOCALES.has(language) ? { locale: language as 'ru' | 'ro' } : {}),
  })
  for (const doc of docs) {
    names.set(String(doc.id), { title: String(doc.title ?? ''), article: String(doc.article ?? '') })
  }

  return names
}
