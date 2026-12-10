import type { DefaultServerCellComponentProps } from 'payload'

import { PickOrderButton, type PickItem } from '@/collections/Orders/components/list/PickOrderButton'
import { customT } from '@/i18n/labels'

import styles from './StatusCell.module.css'

type Status = 'draft' | 'posted' | 'reversed'

const STATUSES = new Set<string>(['draft', 'posted', 'reversed'])

/**
 * Клітинка статусу в списку переміщень: назва статусу й кнопка збірки (те саме вікно, що в замовленнях).
 * Збирати є що лише в чернетці: проведене чи сторноване переміщення вже відбулося.
 */
export const TransferStatusCell = ({ cellData, i18n, rowData }: DefaultServerCellComponentProps) => {
  if (typeof cellData !== 'string' || !STATUSES.has(cellData)) return <span>—</span>

  const id = rowData?.id ? String(rowData.id) : null
  const number = rowData?.number != null ? String(rowData.number) : null
  const lines: { product?: unknown; quantity?: unknown }[] = Array.isArray(rowData?.lines) ? rowData.lines : []
  const items: PickItem[] = lines.map((line) => {
    const product =
      line?.product && typeof line.product === 'object' ? (line.product as { id?: unknown }).id : line?.product
    return {
      product: product != null ? String(product) || null : null,
      quantity: typeof line?.quantity === 'number' ? line.quantity : null,
    }
  })

  return (
    <span className={styles.statusCell}>
      <span>{customT(i18n.t)(`custom:status:${cellData as Status}`)}</span>
      {id && (
        <PickOrderButton
          id={id}
          orderNumber={number}
          status={cellData}
          items={items}
          disabled={cellData !== 'draft'}
          slugPrefix="transfer-picking"
          texts={{
            label: 'custom:transfersList:pickTransfer',
            title: 'custom:transfersList:pickTransferTitle',
            empty: 'custom:transfersList:pickTransferEmpty',
          }}
          className={styles.pickButton}
        />
      )}
    </span>
  )
}
