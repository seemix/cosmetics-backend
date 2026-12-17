'use client'

import { useCallback, useEffect } from 'react'
import { CheckboxField, useForm, useFormFields, useTranslation } from '@payloadcms/ui'
import type { CheckboxFieldClientComponent } from 'payload'

import { customT } from '@/i18n/labels'
import { carrierFeeBani } from '@/utilities/carrierFee'
import { formatMDL } from '@/utilities/money'

import { idOfFormValue, useOrderDue } from './useOrderDue'

/**
 * Галочка «Доставка 3%» надходження по замовленню: сума стає залишком до сплати мінус 3 %, а ці 3 %
 * списуються на витрати (`remainder: expense`, стаття за замовчуванням — доставка з налаштувань).
 * Зняття повертає повний залишок і «лишити боргом». Остаточно суму рахує сервер при проведенні.
 */
export const CarrierFeeField: CheckboxFieldClientComponent = (props) => {
  const { dispatchFields } = useForm()
  const order = idOfFormValue(useFormFields(([fields]) => fields.order?.value))
  const amountBani = Number(useFormFields(([fields]) => fields.amountBani?.value)) || 0
  const checked = useFormFields(([fields]) => fields[props.path]?.value) === true
  const { t } = useTranslation()
  const dueBani = useOrderDue(order)

  const feeBani = dueBani === null ? 0 : carrierFeeBani(dueBani)
  const netBani = dueBani === null ? 0 : dueBani - feeBani

  const apply = useCallback(
    (on: boolean) => {
      if (dueBani === null || dueBani <= 0) return
      dispatchFields({ type: 'UPDATE', path: 'amountBani', value: on ? netBani : dueBani })
      dispatchFields({ type: 'UPDATE', path: 'remainder', value: on ? 'expense' : 'credit' })
    },
    [dispatchFields, dueBani, netBani],
  )

  // Залишок підвантажується після відкриття вікна: сума підлаштовується під уже поставлену галочку.
  useEffect(() => {
    if (checked && dueBani !== null && dueBani > 0 && amountBani !== netBani) apply(true)
  }, [amountBani, apply, checked, dueBani, netBani])

  if (dueBani === null || dueBani <= 0) return null

  return (
    <div>
      <CheckboxField {...props} onChange={apply} />
      {checked && (
        <p style={{ margin: '4px 0 0' }}>
          {customT(t)('custom:cashForm:carrierFee', { fee: formatMDL(feeBani), amount: formatMDL(netBani) })}
        </p>
      )}
    </div>
  )
}
