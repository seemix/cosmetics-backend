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
      <svg viewBox="40 40 400 400" width="24" height="24" aria-hidden="true">
        {/* Білий фон: без нього літера «Н» зникає на темній темі. */}
        <rect x="40" y="40" width="400" height="400" rx="64" fill="#fff" />
        <path
          fill="#da291c"
          d="M205 213v-85h-42l65-65q12-11 24 0l65 65h-42v85zM205 267v85h-42l65 65q12 11 24 0l65-65h-42v-85zM128 173v134l-61-56q-11-11 0-22zM352 173v134l61-56q11-11 0-22z"
        />
      </svg>
    </button>
  )
}
