'use client'

import { Button, toast, useAuth, useConfig, useDocumentInfo, useTranslation } from '@payloadcms/ui'
import { useEffect, useState } from 'react'

import { customT } from '@/i18n/labels'
import { COD_STATUSES, type CodStatus as CodStatusValue } from '@/services/novapost/statuses'

type Cod = { codStatus: CodStatusValue | null; codAmount: number | null; codCheckedAt: string | null }

type SavedShipment = { ttn?: string | null } & Partial<Cod>

const isCodStatus = (value: unknown): value is CodStatusValue =>
  (COD_STATUSES as readonly unknown[]).includes(value)

/**
 * Накладений платіж у групі «Відправлення»: стан (заплатив отримувач, переказ надіслано — 10, зараховано — 11),
 * сума, час перевірки й кнопка «Перевірити зарахування». Видно admin і manager, якщо в збереженому замовленні
 * є ТТН. Перевірка пише лише поля накладеного платежу на сервері, тож форму не перечитує.
 */
export const CodStatus = () => {
  const { id, savedDocumentData } = useDocumentInfo()
  const { user } = useAuth()
  const { config } = useConfig()
  const { i18n, t } = useTranslation()
  const tc = customT(t)

  const saved = (savedDocumentData?.shipment ?? {}) as SavedShipment
  const ttn = saved.ttn || null
  const savedCod: Cod = {
    codStatus: isCodStatus(saved.codStatus) ? saved.codStatus : null,
    codAmount: typeof saved.codAmount === 'number' ? saved.codAmount : null,
    codCheckedAt: saved.codCheckedAt ?? null,
  }
  const [cod, setCod] = useState<Cod>(savedCod)
  const [busy, setBusy] = useState(false)

  // Збережено новий номер (або документ перечитано): стан береться зі збережених даних.
  useEffect(() => {
    setCod({ codStatus: savedCod.codStatus, codAmount: savedCod.codAmount, codCheckedAt: savedCod.codCheckedAt })
  }, [ttn, savedCod.codStatus, savedCod.codAmount, savedCod.codCheckedAt])

  const roles = (user as { roles?: string[] } | null)?.roles
  if (!id || !ttn || !(roles?.includes('admin') || roles?.includes('manager'))) return null

  const check = async () => {
    setBusy(true)
    try {
      const response = await fetch(`${config.routes.api}/orders/${id}/shipment/cod`, {
        method: 'POST',
        credentials: 'same-origin',
      })
      const body = (await response.json().catch(() => ({}))) as { code?: string; cod?: Cod }

      if (response.ok && body.cod) {
        setCod(body.cod)
      } else if (body.code === 'SHIPMENT_NOT_FOUND') {
        toast.error(tc('custom:shipmentPanel:notFound'))
      } else {
        toast.error(tc('custom:codPanel:failed'))
      }
    } catch {
      toast.error(tc('custom:codPanel:failed'))
    } finally {
      setBusy(false)
    }
  }

  const status = cod.codStatus ? tc(`custom:codStatus:${cod.codStatus}`) : tc('custom:codPanel:notChecked')
  const checkedAt = cod.codCheckedAt ? new Date(cod.codCheckedAt).toLocaleString(i18n.language) : null

  return (
    <div className="field-type" style={{ marginBottom: 'var(--base)' }}>
      <div className="field-label">{tc('custom:field:codStatus')}</div>
      <div>
        {status}
        {cod.codAmount !== null && cod.codStatus !== 'none' && ` · ${tc('custom:codPanel:amount', { amount: cod.codAmount })}`}
      </div>
      {checkedAt && (
        <div style={{ color: 'var(--theme-elevation-500)', fontSize: '0.85em' }}>
          {tc('custom:codPanel:checkedAt', { date: checkedAt })}
        </div>
      )}
      {cod.codStatus !== 'received' && (
        <Button buttonStyle="secondary" disabled={busy} onClick={check} size="small">
          {busy ? tc('custom:codPanel:checking') : tc('custom:codPanel:check')}
        </Button>
      )}
    </div>
  )
}
