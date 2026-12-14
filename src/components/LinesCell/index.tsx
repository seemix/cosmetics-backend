import type { DefaultServerCellComponentProps } from 'payload'

import { ItemsAccordion } from '@/collections/Orders/components/list/ItemsAccordion'
import { customT } from '@/i18n/labels'
import { formatMDL } from '@/utilities/money'
import { findProductNames, relationId } from '@/utilities/productNames'

type Line = { product?: unknown; quantity?: number | null; unitPriceBani?: number | null; amountBani?: number | null }

const money = (value: unknown): string => (typeof value === 'number' && Number.isFinite(value) ? formatMDL(value) : '—')

/**
 * Клітинка «Позиції» у списках складських документів: такий самий accordion, як «Товари» у замовленнях.
 * Ціна й сума показуються, лише якщо вони є в рядках (закупки); переміщення мають тільки кількість.
 */
export const LinesCell = async ({ cellData, i18n, payload }: DefaultServerCellComponentProps) => {
  const lines: Line[] = Array.isArray(cellData) ? cellData : []
  if (lines.length === 0) return <span>—</span>

  const t = customT(i18n.t)
  const names = await findProductNames(
    payload,
    i18n.language,
    lines.map((line) => line.product),
  )

  const units = lines.reduce((sum, line) => sum + (typeof line.quantity === 'number' ? line.quantity : 0), 0)
  const priced = lines.some((line) => typeof line.unitPriceBani === 'number')

  return (
    <ItemsAccordion summary={t('custom:ordersList:itemsSummary', { count: lines.length, units })}>
      <table>
        <tbody>
          {lines.map((line, index) => {
            const id = relationId(line.product)
            const name = id ? names.get(id) : undefined
            return (
              <tr key={`${id ?? 'line'}-${index}`}>
                <td className="orders-list-items__title">
                  {name?.article || '—'} | {name?.title || t('custom:ordersList:unknownProduct')}
                </td>
                <td className="orders-list-items__num">× {line.quantity ?? 0}</td>
                {priced && (
                  <>
                    <td className="orders-list-items__num">{money(line.unitPriceBani)}</td>
                    <td className="orders-list-items__num">{money(line.amountBani)}</td>
                  </>
                )}
              </tr>
            )
          })}
        </tbody>
      </table>
    </ItemsAccordion>
  )
}
