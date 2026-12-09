import { APIError, type CollectionBeforeChangeHook } from 'payload'

import { customT } from '@/i18n'
import { cents, isOrderEditable, isOrderPosted, relationID, sameItems } from '@/services/orders/orderState'
import {
  FORBIDDEN_TRANSITION_ERRORS,
  FORBIDDEN_TRANSITION_STATUS,
  forbiddenTransition,
} from '@/services/orders/orderTransitions'

/**
 * Сума продажу змінюється лише в замовленні, що чекає проведення й не оплачене (В20).
 * Проведене, оплачене, скасоване чи історичне замовлення не змінює позиції, суму, знижку,
 * клієнта, склад (В22) і менеджера (дизайн, розд. 9.2, F6, S2.1). Правила переходів статусу в
 * `orderTransitions.ts`: тут діють кінцеве скасування й вихід з проведеного `shipped` лише скасуванням,
 * заборону `backorder → shipped` (В23) тримає `postOrderStock`.
 * На update перевіряються лише поля, що прийшли в `data`: адмінка надсилає весь документ,
 * тому однакові значення пропускаються, а змінені відхиляються.
 */
export const guardPostedOrder: CollectionBeforeChangeHook = ({ data, originalDoc, operation, req }) => {
  if (operation !== 'update' || !data || !originalDoc) return data

  const statusChanged = 'status' in data && data.status && data.status !== originalDoc.status

  // Скасування кінцеве, проведене `shipped` лише скасовується (`orderTransitions.ts`).
  // `backorder → shipped` перевіряє `postOrderStock`, уже після перерахунку позицій.
  const forbidden = statusChanged
    ? forbiddenTransition(originalDoc.status, data.status, { posted: isOrderPosted(originalDoc) })
    : null
  if (forbidden === 'cancelledFinal' || forbidden === 'postedShippedOnlyToCancelled') {
    throw new APIError(customT(req.t)(FORBIDDEN_TRANSITION_ERRORS[forbidden]), FORBIDDEN_TRANSITION_STATUS, undefined, true)
  }

  if (isOrderEditable(originalDoc)) return data

  const changed =
    ('items' in data && data.items !== undefined && !sameItems(data.items, originalDoc.items)) ||
    ('total' in data && data.total !== undefined && cents(data.total) !== cents(originalDoc.total)) ||
    ('discount' in data && cents(data.discount) !== cents(originalDoc.discount)) ||
    ('customer' in data && relationID(data.customer) !== relationID(originalDoc.customer)) ||
    ('warehouse' in data && relationID(data.warehouse) !== null && relationID(data.warehouse) !== relationID(originalDoc.warehouse)) ||
    ('manager' in data && relationID(data.manager) !== relationID(originalDoc.manager))

  if (changed) {
    const key = isOrderPosted(originalDoc) ? 'custom:error:postedOrderLocked' : 'custom:error:orderLocked'
    throw new APIError(customT(req.t)(key), 400, undefined, true)
  }

  return data
}
