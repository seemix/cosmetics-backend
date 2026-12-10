import type { ServerProps } from 'payload'

import { dayKey, startOfDay } from '@/utilities/period'

import { datePresetRanges } from './quickFilterWhere'
import { OrdersQuickFiltersClient } from './QuickFiltersClient'

/**
 * Кнопки швидких фільтрів над таблицею замовлень. Межі днів рахуються на сервері в поясі обліку,
 * щоб «Сьогодні» означало календарний день магазину, а не браузера.
 * У списку складів є й неактивні: за ними лишаються старі замовлення.
 */
export const OrdersQuickFilters = async ({ payload, user }: ServerProps) => {
  const ranges = datePresetRanges(dayKey(new Date()), startOfDay)
  const { docs } = await payload.find({
    collection: 'warehouses',
    sort: 'sortOrder',
    pagination: false,
    depth: 0,
    user,
    overrideAccess: false,
  })
  const warehouses = docs.map(({ id, name }) => ({ id: String(id), name }))

  return <OrdersQuickFiltersClient ranges={ranges} warehouses={warehouses} />
}
