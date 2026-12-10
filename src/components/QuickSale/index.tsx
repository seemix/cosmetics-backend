import { Gutter } from '@payloadcms/ui'
import { notFound } from 'next/navigation'
import type { DocumentViewServerProps } from 'payload'

import { checkRole } from '@/access/utilities'

import { QuickSaleView } from './QuickSaleView'

/**
 * Сторінка «Швидка продажа» (`/admin/globals/quick-sale`, замінює вигляд глобала `quick-sale`).
 * Admin і manager; інші ролі отримують 404. Клієнту передаються лише маршрути, дані він бере
 * з `/api/orders/quick-sale*`.
 */
export const QuickSalePage = ({ initPageResult, payload }: DocumentViewServerProps) => {
  if (!checkRole(['admin', 'manager'], initPageResult.req.user)) notFound()

  return (
    <Gutter>
      <QuickSaleView adminRoute={payload.config.routes.admin} apiRoute={payload.config.routes.api} />
    </Gutter>
  )
}
