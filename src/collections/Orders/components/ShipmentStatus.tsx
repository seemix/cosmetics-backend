'use client'

import { Button, toast, useAuth, useConfig, useDocumentInfo, useTranslation } from '@payloadcms/ui'
import { useEffect, useState } from 'react'

import { customT } from '@/i18n/labels'
import { statusLabelKey } from '@/services/novapost/statuses'

type Status = { statusCode: string | null; statusText: string | null; statusUpdatedAt: string | null }

type SavedShipment = { ttn?: string | null } & Partial<Status>

/**
 * Статус доставки в групі «Відправлення» (В28, N8): назва зі словника за кодом (у API немає російської),
 * для невідомого коду — текст з API, час оновлення й кнопка «Оновити статус». Видно, якщо в збереженому
 * замовленні є ТТН. Оновлення пише лише поля статусу на сервері, тож форму не перечитує (незбережені
 * правки лишаються); показується відповідь ендпоінта.
 */
export const ShipmentStatus = () => {
  const { id, savedDocumentData } = useDocumentInfo()
  const { user } = useAuth()
  const { config } = useConfig()
  const { i18n, t } = useTranslation()
  const tc = customT(t)

  const saved = (savedDocumentData?.shipment ?? {}) as SavedShipment
  const ttn = saved.ttn || null
  const [status, setStatus] = useState<Status>({
    statusCode: saved.statusCode ?? null,
    statusText: saved.statusText ?? null,
    statusUpdatedAt: saved.statusUpdatedAt ?? null,
  })
  const [busy, setBusy] = useState(false)

  // Збережено новий номер (або документ перечитано): статус береться зі збережених даних.
  useEffect(() => {
    setStatus({
      statusCode: saved.statusCode ?? null,
      statusText: saved.statusText ?? null,
      statusUpdatedAt: saved.statusUpdatedAt ?? null,
    })
  }, [ttn, saved.statusCode, saved.statusText, saved.statusUpdatedAt])

  const roles = (user as { roles?: string[] } | null)?.roles
  if (!id || !ttn || !(roles?.includes('admin') || roles?.includes('manager'))) return null

  const key = statusLabelKey(status.statusCode)
  const name = key ? tc(key) : status.statusText

  const refresh = async () => {
    setBusy(true)
    try {
      const response = await fetch(`${config.routes.api}/orders/${id}/shipment/refresh`, {
        method: 'POST',
        credentials: 'same-origin',
      })
      const body = (await response.json().catch(() => ({}))) as { code?: string; shipment?: Status }

      if (response.ok && body.shipment) {
        setStatus(body.shipment)
      } else if (body.code === 'SHIPMENT_NOT_FOUND') {
        toast.error(tc('custom:shipmentPanel:notFound'))
      } else {
        toast.error(tc('custom:shipmentPanel:failed'))
      }
    } catch {
      toast.error(tc('custom:shipmentPanel:failed'))
    } finally {
      setBusy(false)
    }
  }

  const updatedAt = status.statusUpdatedAt ? new Date(status.statusUpdatedAt).toLocaleString(i18n.language) : null

  return (
    <div className="field-type" style={{ marginBottom: 'var(--base)' }}>
      <div className="field-label">{tc('custom:field:shipmentStatus')}</div>
      <div>{name || tc('custom:shipmentPanel:noStatus')}</div>
      {updatedAt && (
        <div style={{ color: 'var(--theme-elevation-500)', fontSize: '0.85em' }}>
          {tc('custom:shipmentPanel:updatedAt', { date: updatedAt })}
        </div>
      )}
      <Button buttonStyle="secondary" disabled={busy} onClick={refresh} size="small">
        {busy ? tc('custom:shipmentPanel:refreshing') : tc('custom:shipmentPanel:refresh')}
      </Button>
    </div>
  )
}
