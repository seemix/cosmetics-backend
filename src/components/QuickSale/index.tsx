import { Gutter } from '@payloadcms/ui'
import { notFound } from 'next/navigation'
import type { ListViewServerProps } from 'payload'

import { checkRole } from '@/access/utilities'

import { QuickSaleView } from './QuickSaleView'

/**
 * Сторінка «Швидка продажа» (`/admin/collections/quick-sale`, замінює список колекції `quick-sale`).
 * Admin і manager; інші ролі отримують 404. Клієнту передаються лише маршрути, дані він бере
 * з `/api/orders/quick-sale*`.
 */
export const QuickSalePage = ({ payload, user }: ListViewServerProps) => {
  if (!checkRole(['admin', 'manager'], user)) notFound()

  return (
    <Gutter>
      <QuickSaleView adminRoute={payload.config.routes.admin} apiRoute={payload.config.routes.api} />
    </Gutter>
  )
}
