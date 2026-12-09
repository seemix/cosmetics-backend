'use client'

import { FieldLabel, fieldBaseClass, useField, useFormFields, useTranslation } from '@payloadcms/ui'
import type { SelectFieldClientComponent } from 'payload'

import { customT } from '@/i18n/labels'

import { PaymentBadge } from './PaymentBadge'

/** Поле `paymentState` у сайдбарі замовлення: та сама мітка, що й у списку. Лише перегляд. */
export const PaymentStateField: SelectFieldClientComponent = ({ field, path: pathFromProps }) => {
  const { path, value } = useField<string>({ potentiallyStalePath: pathFromProps })
  const paidBani = useFormFields(([fields]) => fields.paidBani?.value)
  const total = useFormFields(([fields]) => fields.total?.value)
  const { t } = useTranslation()

  return (
    <div className={`${fieldBaseClass} read-only`}>
      <FieldLabel label={field.label} path={path} />
      <PaymentBadge state={value} paidBani={paidBani} total={total} t={customT(t)} />
    </div>
  )
}
