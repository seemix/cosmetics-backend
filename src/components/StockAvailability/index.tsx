'use client'

import { useEffect, useState } from 'react'
import { useConfig, useFormFields, useTranslation } from '@payloadcms/ui'
import type { RelationshipFieldClientComponent } from 'payload'

import type { ProductStockQty } from '@/endpoints/getProductStock'
import { customT } from '@/i18n/labels'

type Props = {
  /** Шлях поля складу в документі: `warehouse` у замовленні, `fromWarehouse` у переміщенні. */
  warehousePath: string
  /** Масив власного резерву документа (`accounting.reservedItems` у замовленні): його кількість додається до доступного. */
  reservedPath?: string
  /** Документ приходу (закупка): кількість рядка не списується, тож не підсвічується, коли перевищує доступне. */
  incoming?: boolean
}

const idOf = (value: unknown): string | null => {
  if (typeof value === 'string') return value || null
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (value && typeof value === 'object') {
    const record = value as { id?: unknown; value?: unknown }
    const nested = record.value ?? record.id
    return nested && nested !== value ? idOf(nested) : null
  }
  return null
}

/**
 * Доступний залишок товару рядка на обраному складі (кількість − резерв), як у швидкій продажі.
 * Ставиться в `afterInput` поля товару в рядку масиву; лише показ, у документ нічого не пише.
 */
export const StockAvailability: RelationshipFieldClientComponent = (props) => {
  const { path, warehousePath, reservedPath, incoming } = props as typeof props & Props
  const rowPath = path.slice(0, path.lastIndexOf('.'))
  const { config } = useConfig()
  const { t } = useTranslation()

  const productId = useFormFields(([fields]) => idOf(fields[path]?.value))
  const warehouseId = useFormFields(([fields]) => idOf(fields[warehousePath]?.value))
  const quantity = useFormFields(([fields]) => Number(fields[`${rowPath}.quantity`]?.value) || 0)
  // Резерв цього ж замовлення вже сидить у `reserved` складу: повертаємо його, щоб не рахувати двічі.
  const ownReserved = useFormFields(([fields]) => {
    if (!reservedPath || !productId || !warehouseId) return 0
    const rows = Number(fields[reservedPath]?.value) || 0
    let sum = 0
    for (let index = 0; index < rows; index++) {
      const row = `${reservedPath}.${index}`
      if (idOf(fields[`${row}.product`]?.value) === productId && idOf(fields[`${row}.warehouse`]?.value) === warehouseId) {
        sum += Number(fields[`${row}.qty`]?.value) || 0
      }
    }
    return sum
  })

  const [stock, setStock] = useState<ProductStockQty | null>(null)

  useEffect(() => {
    setStock(null)
    if (!productId) return

    const controller = new AbortController()
    fetch(`${config.routes.api}/stock/product/${encodeURIComponent(productId)}`, {
      credentials: 'include',
      cache: 'no-store',
      signal: controller.signal,
    })
      .then((response) => (response.ok ? (response.json() as Promise<ProductStockQty>) : null))
      .then((body) => {
        if (!controller.signal.aborted) setStock(body)
      })
      .catch(() => undefined)

    return () => controller.abort()
  }, [config.routes.api, productId])

  if (!productId || !warehouseId || !stock) return null

  const balance = stock.warehouses.find((warehouse) => warehouse.id === warehouseId)
  const available = (balance?.available ?? 0) + ownReserved

  return (
    <div
      style={{
        marginTop: 4,
        fontSize: '0.85em',
        color: !incoming && quantity > available ?'var(--theme-error-500)' : 'var(--theme-elevation-500)',
      }}
    >
      {customT(t)('custom:quickSale:available', { qty: String(available) })}
    </div>
  )
}
