'use client'

import { useEffect, useState } from 'react'
import { SelectField, useConfig, useField, useFormFields, useTranslation } from '@payloadcms/ui'
import type { SelectFieldClientComponent } from 'payload'

import { customT } from '@/i18n/labels'
import { formatMDL } from '@/utilities/money'

const idOf = (value: unknown): string | null => {
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  if (value && typeof value === 'object') return idOf((value as { value?: unknown; id?: unknown }).value ?? (value as { id?: unknown }).id)
  return null
}

/**
 * Поле `remainder` надходження (В29): коли сума менша за залишок до сплати замовлення, показує цей
 * залишок і вибір — лишити боргом чи списати на витрати. Інакше нічого не показує й повертає `credit`.
 * Залишок до сплати береться з `GET /api/orders/:id/accept-payment` (`dueBani`); остаточно його рахує
 * сервер при проведенні.
 */
export const RemainderField: SelectFieldClientComponent = (props) => {
  const { path, value, setValue } = useField<string>({ potentiallyStalePath: props.path })
  const order = idOf(useFormFields(([fields]) => fields.order?.value))
  const amountBani = Number(useFormFields(([fields]) => fields.amountBani?.value)) || 0
  const { config } = useConfig()
  const { t } = useTranslation()
  const [dueBani, setDueBani] = useState<number | null>(null)
  const apiRoute = config.routes.api

  useEffect(() => {
    setDueBani(null)
    if (!order) return
    const controller = new AbortController()

    const load = async () => {
      try {
        const response = await fetch(`${apiRoute}/orders/${order}/accept-payment`, {
          credentials: 'same-origin',
          signal: controller.signal,
        })
        if (!response.ok) return
        const body = (await response.json()) as { dueBani?: unknown }
        if (typeof body.dueBani === 'number') setDueBani(body.dueBani)
      } catch {
        // Залишок невідомий: вибору немає, надходження проводиться як звичайне.
      }
    }
    void load()

    return () => controller.abort()
  }, [apiRoute, order])

  const restBani = dueBani === null ? 0 : dueBani - amountBani
  const visible = restBani > 0 && amountBani > 0

  // Без залишку списувати нічого: значення повертається до типового, щоб не ховати вибір «витрати».
  useEffect(() => {
    if (dueBani !== null && !visible && value === 'expense') setValue('credit')
  }, [dueBani, setValue, value, visible])

  if (!visible || dueBani === null) return null

  return (
    <div>
      <p style={{ margin: '0 0 8px' }}>
        {customT(t)('custom:cashForm:remainderDue', { due: formatMDL(dueBani), rest: formatMDL(restBani) })}
      </p>
      <SelectField {...props} path={path} />
    </div>
  )
}
