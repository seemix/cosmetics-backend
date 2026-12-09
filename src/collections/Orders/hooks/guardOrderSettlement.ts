import { APIError, type CollectionBeforeChangeHook } from 'payload'

import { customT } from '@/i18n'
import { getCustomerAdvanceBani } from '@/services/finance/customerBalance.service'
import { relationID } from '@/services/orders/orderState'
import { formatMDL } from '@/utilities/money'

/**
 * Ключ `req.context` з дозволом відвантажити залишок у кредит (В24). Ставить лише ендпоінт
 * «Зберегти і провести» (`shipOrder.ts`) на крок відвантаження; з REST `req.context` не передати.
 */
export const SHIP_CREDIT_CONTEXT_KEY = 'orderShipCredit'

/** Поля кредиту в `accounting`: пише лише цей хук. */
const CREDIT_KEYS = ['creditBani', 'creditApprovedBy', 'creditApprovedAt'] as const

/**
 * Розрахунок при проведенні замовлення (В24). Замовлення, яке саме зараз проводиться
 * (`postOrderStock` щойно поставив `accounting.stockPostedAt`), не проводиться з залишком до сплати
 * без явного вибору. Залишок = виручка − сплачено − доступний аванс клієнта (аванс погасить
 * замовлення в `settleCustomerBalance`); у гостя аванс 0, і з залишком він не відвантажується ніколи.
 * Клієнту залишок дозволяється в кредит лише з `SHIP_CREDIT_CONTEXT_KEY`: тоді в замовленні
 * фіксується сума, хто й коли дозволив. Без дозволу 409, транзакція відкочується.
 * Поля кредиту з тіла запиту ігноруються: на create порожні, на update з оригіналу.
 * Має йти після `postOrderStock`.
 */
export const guardOrderSettlement: CollectionBeforeChangeHook = async ({ data, originalDoc, operation, req }) => {
  if (!data || (operation !== 'create' && operation !== 'update')) return data

  const previous = operation === 'update' ? (originalDoc?.accounting ?? {}) : {}
  const accounting: Record<string, unknown> = { ...data.accounting }
  for (const key of CREDIT_KEYS) accounting[key] = previous[key] ?? null
  data.accounting = accounting

  const justPosted = Boolean(accounting.stockPostedAt) && !previous.stockPostedAt
  if (!justPosted) return data

  const revenueBani = Number(accounting.revenueBani) || 0
  const paidBani = operation === 'update' ? Number(originalDoc?.paidBani) || 0 : 0
  const customer = relationID('customer' in data ? data.customer : originalDoc?.customer)
  const advanceBani = customer ? await getCustomerAdvanceBani(req, customer) : 0
  const remainingBani = revenueBani - paidBani - advanceBani
  if (remainingBani <= 0) return data

  const t = customT(req.t)
  const variables = { order: String(data.orderNumber ?? originalDoc?.orderNumber ?? ''), remaining: formatMDL(remainingBani) }
  // Звичайне збереження (ендпоінт завжди ставить ключ, true чи false): підказка про кнопку «Зберегти і провести».
  const viaShipEndpoint = SHIP_CREDIT_CONTEXT_KEY in req.context
  const refuse = (message: string): never => {
    throw new APIError(viaShipEndpoint ? message : `${message}. ${t('custom:error:orderShipUseButton')}`, 409, undefined, true)
  }
  if (!customer) refuse(t('custom:error:orderShipGuestUnpaid', variables))
  if (req.context[SHIP_CREDIT_CONTEXT_KEY] !== true) refuse(t('custom:error:orderShipUnpaid', variables))

  accounting.creditBani = remainingBani
  accounting.creditApprovedBy = relationID(req.user) ?? null
  accounting.creditApprovedAt = new Date().toISOString()
  return data
}
