import type { DefaultServerCellComponentProps } from 'payload'

import { customT } from '@/i18n/labels'
import { toBani, formatMDL } from '@/utilities/money'
import { findProductNames, relationId } from '@/utilities/productNames'

import { ItemsAccordion } from './ItemsAccordion'

import './ordersList.css'

type Item = { product?: unknown; quantity?: number | null; price?: number | null }

const money = (value: unknown): string => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  return formatMDL(toBani(value))
}

/**
 * Клітинка «Товари» у списку замовлень: підсумок, що розгортається (accordion) у перелік позицій.
 * Список читає замовлення з `depth: 0`, тож назви товарів дочитуються одним запитом на рядок.
 */
export const OrderItemsCell = async ({ cellData, i18n, payload }: DefaultServerCellComponentProps) => {
  const items: Item[] = Array.isArray(cellData) ? cellData : []
  if (items.length === 0) return <span>—</span>

  const t = customT(i18n.t)
  const names = await findProductNames(
    payload,
    i18n.language,
    items.map((item) => item.product),
  )

  const units = items.reduce((sum, item) => sum + (typeof item.quantity === 'number' ? item.quantity : 0), 0)

  return (
    <ItemsAccordion summary={t('custom:ordersList:itemsSummary', { count: items.length, units })}>
      <table>
        <tbody>
          {items.map((item, index) => {
            const id = relationId(item.product)
            const name = id ? names.get(id) : undefined
            const title = name?.title || t('custom:ordersList:unknownProduct')
            const article = name?.article || '—'
            const quantity = typeof item.quantity === 'number' ? item.quantity : 0
            const price = typeof item.price === 'number' ? item.price : null
            return (
              <tr key={`${id ?? 'item'}-${index}`}>
                <td className="orders-list-items__title">
                  {article} | {title}
                </td>
                <td className="orders-list-items__num">× {quantity}</td>
                <td className="orders-list-items__num">{money(price)}</td>
                <td className="orders-list-items__num">{price === null ? '—' : money(price * quantity)}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </ItemsAccordion>
  )
}
