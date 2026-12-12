'use client'

import { toast, useTranslation } from '@payloadcms/ui'
import type { MouseEvent } from 'react'

import { customT } from '@/i18n/labels'
import styles from './StatusCell.module.css'

/** Значок Nova Post біля статусу замовлення: при наведенні показує ТТН, клік копіює її. */
export const TtnCopyButton = ({ ttn }: { ttn: string }) => {
  const { t } = useTranslation()
  const tc = customT(t)

  const copy = async (event: MouseEvent) => {
    // Клітинка може бути всередині посилання на замовлення.
    event.preventDefault()
    event.stopPropagation()

    try {
      await navigator.clipboard.writeText(ttn)
      toast.success(tc('custom:shipmentPanel:copied', { ttn }))
    } catch {
      // Буфер обміну недоступний (наприклад, адмінка відкрита по http): номер показується, щоб скопіювати вручну.
      toast.error(tc('custom:shipmentPanel:copyFailed', { ttn }))
    }
  }

  return (
    <button type="button" className={styles.ttnButton} onClick={copy} title={ttn} aria-label={tc('custom:shipmentPanel:copy', { ttn })}>
      <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
        <rect width="24" height="24" rx="4" fill="#da291c" />
        <path fill="#fff" d="M12 3l5 5h-3v3h-4V8H7zM12 21l-5-5h3v-3h4v3h3zM3 12l4-4v8zM21 12l-4 4V8z" />
      </svg>
    </button>
  )
}
