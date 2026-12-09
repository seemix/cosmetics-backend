import { Pill } from '@payloadcms/ui'
import type { ComponentProps } from 'react'

import type { CustomTranslationsKeys } from '@/i18n'
import { formatMDL, toBani } from '@/utilities/money'

import styles from './PaymentBadge.module.css'

type PillStyle = NonNullable<ComponentProps<typeof Pill>['pillStyle']>

const PAYMENT_STATES: Record<string, { style: PillStyle; label: CustomTranslationsKeys; className?: string }> = {
  unpaid: { style: 'error', label: 'custom:option:paymentUnpaid' },
  partial: { style: 'warning', label: 'custom:option:paymentPartial' },
  paid: { style: 'success', label: 'custom:option:paymentPaid', className: styles.paidPill },
}

type Props = {
  state: unknown
  /** Сплачено, у банях. */
  paidBani: unknown
  /** Сума замовлення, у леях. */
  total: unknown
  t: (key: CustomTranslationsKeys) => string
}

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/** Мітка стану оплати й під нею «сплачено / сума» в MDL (В24). */
export const PaymentBadge = ({ state, paidBani, total, t }: Props) => {
  const payment = typeof state === 'string' ? PAYMENT_STATES[state] : undefined
  if (!payment) return <span>—</span>

  const paid = formatMDL(isNumber(paidBani) ? Math.round(paidBani) : 0)
  const sum = isNumber(total) ? formatMDL(toBani(total)) : '—'

  return (
    <span className={styles.payment}>
      <Pill pillStyle={payment.style} size="small" className={payment.className}>
        {t(payment.label)}
      </Pill>
      <span className={styles.amounts}>
        {paid} / {sum}
      </span>
    </span>
  )
}
