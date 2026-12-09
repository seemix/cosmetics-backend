import type { TypedUser } from 'payload'

import { checkRole } from '@/access/utilities'

import { BulkPricesButton } from './BulkPricesButton'

/** Масове редагування цін у списку товарів, лише для admin. */
export const BulkPrices = ({ user }: { user?: TypedUser | null }) => {
  if (!checkRole(['admin'], user)) return null

  return <BulkPricesButton />
}
