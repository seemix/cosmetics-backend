'use client'

import { useCallback, useEffect } from 'react'
import { CheckboxField, useForm, useFormFields, useTranslation } from '@payloadcms/ui'
import type { CheckboxFieldClientComponent } from 'payload'

import { customT } from '@/i18n/labels'
import { carrierFeeBani, formatCarrierFeePercent } from '@/utilities/carrierFee'
import { formatMDL } from '@/utilities/money'

import { idOfFormValue, useOrderDue } from './useOrderDue'

/**
 * Галочка «Доставка N%» надходження по замовленню (N — `carrierFeeBp` з налаштувань обліку): сума стає
 * залишком до сплати мінус N %, а ці N % списуються на витрати (`remainder: expense`, стаття за
 * замовчуванням — доставка з налаштувань). Зняття повертає повний залишок і «лишити боргом».
 * Остаточно суму рахує сервер при проведенні. З нульовим відсотком галочки немає.
 */
export const CarrierFeeField: CheckboxFieldClientComponent = (props) => {
  const { dispatchFields } = useForm()
  const order = idOfFormValue(useFormFields(([fields]) => fields.order?.value))
  const amountBani = Number(useFormFields(([fields]) => fields.amountBani?.value)) || 0
  const checked = useFormFields(([fields]) => fields[props.path]?.value) === true
  const { t } = useTranslation()
  const due = useOrderDue(order)

  const dueBani = due?.dueBani ?? 0
  const bp = due?.carrierFeeBp ?? 0
  const available = dueBani > 0 && bp > 0
  const feeBani = carrierFeeBani(dueBani, bp)
  const netBani = dueBani - feeBani

  const apply = useCallback(
    (on: boolean) => {
      if (!available) return
      dispatchFields({ type: 'UPDATE', path: 'amountBani', value: on ? netBani : dueBani })
      dispatchFields({ type: 'UPDATE', path: 'remainder', value: on ? 'expense' : 'credit' })
    },
    [available, dispatchFields, dueBani, netBani],
  )

  // Залишок підвантажується після відкриття вікна: сума підлаштовується під уже поставлену галочку.
  useEffect(() => {
    if (checked && available && amountBani !== netBani) apply(true)
  }, [amountBani, apply, available, checked, netBani])

  if (!available) return null

  const tc = customT(t)

  return (
    <div>
      <CheckboxField
        {...props}
        field={{ ...props.field, label: tc('custom:cashForm:carrierFeeLabel', { percent: formatCarrierFeePercent(bp) }) }}
        onChange={apply}
      />
      {checked && (
        <p style={{ margin: '4px 0 0' }}>
          {tc('custom:cashForm:carrierFee', { fee: formatMDL(feeBani), amount: formatMDL(netBani) })}
        </p>
      )}
    </div>
  )
}
