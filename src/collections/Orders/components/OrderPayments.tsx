'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { useAuth, useConfig, useDocumentInfo, useTranslation } from '@payloadcms/ui'

import type { OrderPaymentRow } from '@/collections/Orders/endpoints/getOrderPayments'
import { formatDate } from '@/components/ReportsView/lib/format'
import type { CustomTranslationsKeys } from '@/i18n'
import { customT } from '@/i18n/labels'
import { formatMDL } from '@/utilities/money'
import { ACCOUNTING_TIME_ZONE } from '@/utilities/period'

import styles from './OrderPayments.module.css'

const KIND_LABELS: Record<OrderPaymentRow['kind'], CustomTranslationsKeys> = {
  receipt: 'custom:option:customerMoveReceipt',
  refund: 'custom:option:customerMoveRefund',
  opening: 'custom:option:customerMoveOpening',
  allocation: 'custom:option:customerMoveAllocation',
  release: 'custom:option:customerMoveRelease',
  reversal: 'custom:option:customerMoveReversal',
}

/** Таблиця рухів оплати під позиціями замовлення (В24). Лише перегляд; у новому замовленні її немає. */
export const OrderPayments = () => {
  const { id, lastUpdateTime } = useDocumentInfo()
  const { user } = useAuth()
  const { config } = useConfig()
  const { t, i18n } = useTranslation()
  const [rows, setRows] = useState<OrderPaymentRow[] | null>(null)
  const [failed, setFailed] = useState(false)

  const roles = (user as { roles?: string[] } | null)?.roles
  const visible = Boolean(id) && Boolean(roles?.includes('admin') || roles?.includes('manager'))
  const apiRoute = config.routes.api

  // `lastUpdateTime`: після збереження замовлення (відвантаження, скасування) рухи могли змінитися.
  useEffect(() => {
    if (!visible) return
    const controller = new AbortController()
    setFailed(false)

    const load = async () => {
      try {
        const response = await fetch(`${apiRoute}/orders/${id}/payments`, {
          credentials: 'same-origin',
          signal: controller.signal,
        })
        if (!response.ok) throw new Error(String(response.status))
        setRows(((await response.json()) as { rows: OrderPaymentRow[] }).rows)
      } catch {
        if (!controller.signal.aborted) setFailed(true)
      }
    }
    void load()

    return () => controller.abort()
  }, [apiRoute, id, lastUpdateTime, visible])

  if (!visible) return null

  const tr = customT(t)
  // Адмінка може стояти в корені (`routes.admin = '/'`), тоді без обрізання вийшло б `//collections/...`.
  const adminRoute = config.routes.admin.replace(/\/+$/, '')

  return (
    <div className={styles.payments}>
      <h4 className={styles.title}>{tr('custom:orderPayments:title')}</h4>
      {failed ? (
        <p role="alert" className={styles.error}>
          {tr('custom:orderPayments:loadFailed')}
        </p>
      ) : !rows ? (
        <p className={styles.muted}>…</p>
      ) : rows.length === 0 ? (
        <p className={styles.muted}>{tr('custom:orderPayments:empty')}</p>
      ) : (
        <div className={styles.scroll}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>{tr('custom:term:date')}</th>
                <th>{tr('custom:term:kind')}</th>
                <th className={styles.amount}>{tr('custom:orderPayments:amount')}</th>
                <th>{tr('custom:orderPayments:document')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td>{formatDate(row.date, i18n.language, ACCOUNTING_TIME_ZONE)}</td>
                  <td>{tr(KIND_LABELS[row.kind])}</td>
                  <td className={styles.amount}>{formatMDL(row.orderDeltaBani)}</td>
                  <td>
                    {row.linkable ? (
                      <Link href={`${adminRoute}/collections/${row.docCollection}/${row.docId}`}>
                        {row.docNumber || row.docId}
                      </Link>
                    ) : (
                      row.docNumber || row.docId
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
