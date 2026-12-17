'use client'

import { useEffect } from 'react'
import { SelectField, useField, useFormFields, useTranslation } from '@payloadcms/ui'
import type { SelectFieldClientComponent } from 'payload'

import { customT } from '@/i18n/labels'
import { formatMDL } from '@/utilities/money'

import { idOfFormValue, useOrderDue } from './useOrderDue'

/**
 * Поле `remainder` надходження (В29): коли сума менша за залишок до сплати замовлення, показує цей
 * залишок і вибір — лишити боргом чи списати на витрати. Інакше нічого не показує й повертає `credit`.
 * З галочкою «Доставка %» (`carrierFee`) вибору немає: залишок списує вона.
 */
export const RemainderField: SelectFieldClientComponent = (props) => {
  const { path, value, setValue } = useField<string>({ potentiallyStalePath: props.path })
  const order = idOfFormValue(useFormFields(([fields]) => fields.order?.value))
  const amountBani = Number(useFormFields(([fields]) => fields.amountBani?.value)) || 0
  const carrierFee = useFormFields(([fields]) => fields.carrierFee?.value) === true
  const { t } = useTranslation()
  const dueBani = useOrderDue(order)?.dueBani ?? null

  const restBani = dueBani === null ? 0 : dueBani - amountBani
  const visible = restBani > 0 && amountBani > 0

  // Без залишку списувати нічого: значення повертається до типового, щоб не ховати вибір «витрати».
  useEffect(() => {
    if (dueBani !== null && !visible && !carrierFee && value === 'expense') setValue('credit')
  }, [carrierFee, dueBani, setValue, value, visible])

  if (!visible || dueBani === null || carrierFee) return null

  return (
    <div>
      <p style={{ margin: '0 0 8px' }}>
        {customT(t)('custom:cashForm:remainderDue', { due: formatMDL(dueBani), rest: formatMDL(restBani) })}
      </p>
      <SelectField {...props} path={path} />
    </div>
  )
}
