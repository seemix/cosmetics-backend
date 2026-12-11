import type { CollectionBeforeChangeHook } from 'payload'

import { usesDivision } from '../deliveryTypes'

const clean = (value: unknown) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '')

/**
 * Прибирає дані неактуального способу доставки (після зміни `deliveryType` у формі вони лишаються
 * в стані форми) і складає `displayName` — заголовок адреси в адмінці й у полях вибору.
 */
export const normalizeAddress: CollectionBeforeChangeHook = ({ data, originalDoc }) => {
  const merged = { ...originalDoc, ...data }
  const deliveryType = merged.deliveryType as string | undefined

  if (usesDivision(deliveryType)) {
    data.street = null
    data.house = null
    data.apartment = null
    data.postalCode = null
  } else if (deliveryType === 'courier') {
    data.division = { ref: null, number: null, name: null, address: null, category: null }
  }

  const division = usesDivision(deliveryType) ? (data.division ?? merged.division) : null
  const place = division
    ? clean(division.name) || clean(division.number)
    : [clean(merged.street), clean(merged.house)].filter(Boolean).join(' ') +
      (clean(merged.apartment) ? `, ${clean(merged.apartment)}` : '')

  const parts = [clean(merged.settlement?.name), place].filter(Boolean).join(', ')
  const name = clean(merged.label)
  data.displayName = name ? `${name}: ${parts}` : parts

  return data
}
