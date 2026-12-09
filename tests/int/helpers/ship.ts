import type { Payload } from 'payload'

import { SHIP_CREDIT_CONTEXT_KEY } from '@/collections/Orders/hooks/guardOrderSettlement'

import type { AuthUser } from './stock'

/**
 * `context` Local API з дозволом відвантажити неоплачений залишок у кредит (В24), як його дає
 * ендпоінт «Зберегти і провести». Діє лише для замовлень клієнта: гість відвантажується після повної оплати.
 */
export const shipOnCredit = { [SHIP_CREDIT_CONTEXT_KEY]: true }

/**
 * Відвантаження з адмінки (Local API від імені `user`): замовлення клієнта в кредит, гостьове
 * спершу оплачується повністю (`paidBani` напряму), бо гість з залишком не відвантажується (В24).
 * Помилки складу (нестача, backorder) виникають раніше за перевірку оплати й лишаються тими самими.
 */
export const shipOrder = async (payload: Payload, id: string | number, user?: AuthUser) => {
  const order = await payload.findByID({ collection: 'orders', id, depth: 0 })
  const revenueBani = order.accounting?.revenueBani ?? Math.round((Number(order.total) || 0) * 100)
  if (!order.customer && (order.paidBani ?? 0) < revenueBani) {
    await payload.update({ collection: 'orders', id, data: { paidBani: revenueBani, paymentState: 'paid' }, depth: 0 })
  }

  return payload.update({ collection: 'orders', id, user, data: { status: 'shipped' }, depth: 0, context: shipOnCredit })
}
