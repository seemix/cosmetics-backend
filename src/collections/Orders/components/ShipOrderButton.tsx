import type { Payload, TypedUser } from 'payload'

import { checkRole } from '@/access/utilities'
import { isOrderAwaitingPosting } from '@/services/orders/orderState'

import { ShipOrderButtonClient } from './ShipOrderButtonClient'

type Props = { id?: number | string; payload: Payload; user?: TypedUser | null }

/**
 * «Зберегти і провести» (В24) у панелі керування замовленням. Чи можна провести, видно лише з облікових
 * полів, яких manager не читає, тому це вирішує сервер: нове замовлення — коли облік складу ввімкнено
 * (воно стане обліковим), наявне — облікове непроведене. Статус перевіряє кнопка за даними документа,
 * бо після «Зберегти» він може змінитися без перезавантаження сторінки.
 */
export const ShipOrderButton = async ({ id, payload, user }: Props) => {
  if (!checkRole(['admin', 'manager'], user)) return null

  if (!id) {
    const settings = await payload.findGlobal({ slug: 'accounting-settings', depth: 0 })
    if (!settings.stockControlEnabled) return null
  } else {
    const order = await payload.findByID({ collection: 'orders', id, depth: 0, overrideAccess: true, disableErrors: true })
    if (!order || !isOrderAwaitingPosting(order)) return null
  }

  return <ShipOrderButtonClient />
}
