import type { PriceChange } from '@/collections/Products/services/bulkPrices.service'

export const PRICE_FIELDS = ['retailPrice', 'wholesalePrice'] as const

type PriceFieldName = (typeof PRICE_FIELDS)[number]

export type PriceRow = { id: string; retailPrice?: number | null; wholesalePrice?: number | null }

/** Введений текст за id товару; поля, яких не торкались, відсутні. */
export type Edits = Record<string, Partial<Record<PriceFieldName, string>>>

/**
 * Число, якщо ціну змінено; `undefined`, якщо вона та сама; `null`, якщо текст неправильний.
 * Приймає кому або крапку, до двох знаків. Стерти наявну ціну не можна.
 */
export const parsePrice = (text: string, current: number | null | undefined): number | null | undefined => {
  const value = text.trim().replace(',', '.')
  if (value === '') return current === null || current === undefined ? undefined : null
  // Наявне значення з довшим дробом не вважається помилкою, поки його не змінили.
  if (value === String(current)) return undefined
  if (!/^\d+(\.\d{1,2})?$/.test(value)) return null

  const price = Number(value)

  return price === current ? undefined : price
}

/** Рядки для ендпоінта (лише змінені ціни) і прапорець, що десь введено неправильне значення. */
export const buildChanges = (rows: PriceRow[], edits: Edits): { items: PriceChange[]; invalid: boolean } => {
  const items: PriceChange[] = []
  let invalid = false

  for (const row of rows) {
    const change: PriceChange = { id: row.id }

    for (const field of PRICE_FIELDS) {
      const text = edits[row.id]?.[field]
      if (text === undefined) continue

      const price = parsePrice(text, row[field])
      if (price === null) invalid = true
      else if (price !== undefined) change[field] = price
    }

    if (Object.keys(change).length > 1) items.push(change)
  }

  return { items, invalid }
}
