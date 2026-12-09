import type { DefaultServerCellComponentProps } from 'payload'

import { customT } from '@/i18n/labels'

import { PaymentBadge } from '../PaymentBadge'

/** Клітинка оплати замовлення: стан і «сплачено / сума». */
export const OrderPaymentStateCell = ({ cellData, i18n, rowData }: DefaultServerCellComponentProps) => (
  <PaymentBadge state={cellData} paidBani={rowData?.paidBani} total={rowData?.total} t={customT(i18n.t)} />
)
