import { APIError, type Endpoint, type PayloadRequest } from 'payload'

import type { Order } from '@/payload-types'
import { isManager } from '@/access/isAdmin'
import { checkRole } from '@/access/utilities'
import { customT, type CustomTranslationsKeys } from '@/i18n'
import { getCarrierFeeBp, getOrderDueBani } from '@/services/finance/orderPayments.service'
import { formatMDL } from '@/utilities/money'

const idOf = (value: unknown): string | null =>
  value && typeof value === 'object' && 'id' in value
    ? String((value as { id: unknown }).id)
    : value
      ? String(value)
      : null

const fail = (req: PayloadRequest, key: CustomTranslationsKeys, status: number, variables?: Record<string, string>): never => {
  throw new APIError(customT(req.t)(key, variables), status, undefined, true)
}

/** Що зробить «Прийняти оплату»: відкриє наявну чернетку або створить нову на `dueBani`. */
type AcceptPaymentPlan = { order: Order; number: string; draftId: string } | { order: Order; number: string; dueBani: number }

/**
 * Перевірки «Прийняти оплату» без створення чернетки: їх використовують і кнопка (GET, щоб бути
 * неактивною), і саме створення (POST). Відмова — `APIError` з текстом для користувача.
 */
const planAcceptPayment = async (req: PayloadRequest, id: string): Promise<AcceptPaymentPlan> => {
  const order = await req.payload.findByID({ collection: 'orders', id, depth: 0, req })
  const number = order.orderNumber ?? id

  if (order.status === 'cancelled') fail(req, 'custom:error:paymentOrderCancelled', 409, { order: number })

  const existing = await req.payload.find({
    collection: 'cash-operations',
    where: {
      order: { equals: id },
      type: { equals: 'customer_receipt' },
      status: { equals: 'draft' },
      ...(isManager(req.user) ? { createdBy: { equals: req.user?.id } } : {}),
    },
    limit: 1,
    depth: 0,
    req,
  })
  if (existing.docs[0]) return { order, number, draftId: String(existing.docs[0].id) }

  // Невідвантажене замовлення аванс клієнта погасить при відвантаженні (В14, В25), тож до оплати
  // лише те, чого аванс не покриває. Проведене аванс гасить одразу, тож аванс поруч із боргом не стоїть.
  const { unpaidBani, advanceBani, dueBani } = await getOrderDueBani(req, order)
  if (unpaidBani <= 0) fail(req, 'custom:error:paymentNothingDue', 409, { order: number })
  if (dueBani <= 0) fail(req, 'custom:error:paymentCoveredByAdvance', 409, { order: number, advance: formatMDL(advanceBani) })

  return { order, number, dueBani }
}

const handleErrors = async (req: PayloadRequest, run: () => Promise<Response>): Promise<Response> => {
  try {
    if (!checkRole(['admin', 'manager'], req.user)) return Response.json({ message: 'Forbidden' }, { status: 403 })
    return await run()
  } catch (error) {
    if (error instanceof APIError) {
      return Response.json({ message: error.message }, { status: error.status })
    }
    req.payload.logger.error({ err: error, msg: 'acceptPayment failed' })
    return Response.json({ message: 'Internal error' }, { status: 500 })
  }
}

/**
 * Кнопка «Прийняти оплату» в замовленні: створює чернетку `customer_receipt` (розд. 6.2) з готовими
 * касою (за `paymentType`: готівка → каса `cash`, переказ → `bank`), замовленням, клієнтом і сумою
 * залишку (у невідвантаженого за вирахуванням авансу клієнта). Проводить її admin або manager (В19) сам, тож оплата
 * лишається підтвердженою людиною.
 * Якщо своя чернетка надходження по цьому замовленню вже є, повертає її, а не створює дубль:
 * manager бачить лише свої операції, тож чужу чернетку він би не відкрив.
 */
export const acceptPayment: Endpoint = {
  path: '/:id/accept-payment',
  method: 'post',

  handler: (req: PayloadRequest): Promise<Response> =>
    handleErrors(req, async () => {
      const id = String(req.routeParams?.id ?? '')
      const plan = await planAcceptPayment(req, id)
      if ('draftId' in plan) return Response.json({ id: plan.draftId })

      const { order, number, dueBani } = plan
      const kind = order.paymentType === 'transfer' ? 'bank' : 'cash'
      const { docs: accounts } = await req.payload.find({
        collection: 'cash-accounts',
        where: { isActive: { equals: true }, kind: { equals: kind } },
        sort: 'name',
        limit: 1,
        depth: 0,
        req,
      })
      if (!accounts[0]) {
        const kindLabel = customT(req.t)(kind === 'bank' ? 'custom:option:accountBank' : 'custom:option:accountCash')
        fail(req, 'custom:error:paymentNoCashAccount', 409, { kind: kindLabel, order: number })
      }

      // Стаття списання залишку (В29) — з налаштувань обліку; її можна змінити у вікні.
      const { deliveryFeeCategory } = await req.payload.findGlobal({ slug: 'accounting-settings', depth: 0, req })

      const operation = await req.payload.create({
        collection: 'cash-operations',
        data: {
          type: 'customer_receipt',
          status: 'draft',
          operationDate: new Date().toISOString(),
          account: accounts[0].id,
          order: id,
          customer: idOf(order.customer),
          amountBani: dueBani,
          remainderCategory: idOf(deliveryFeeCategory),
          comment: `${number}: ${formatMDL(dueBani)}`,
        },
        depth: 0,
        req,
      })

      return Response.json({ id: operation.id }, { status: 201 })
    }),
}

/**
 * Стан кнопки «Прийняти оплату»: `{ available: true }` або `{ available: false, message }` з тією самою
 * причиною, з якою відмовив би POST (скасоване, нічого до сплати, залишок покриває аванс клієнта),
 * і `dueBani` — залишок до сплати (`getOrderDueBani`) та `carrierFeeBp` — відсоток «Доставка %» для вікна надходження.
 * Касу не перевіряє: її відсутність кнопка покаже після натискання.
 */
export const acceptPaymentState: Endpoint = {
  path: '/:id/accept-payment',
  method: 'get',

  handler: (req: PayloadRequest): Promise<Response> =>
    handleErrors(req, async () => {
      const id = String(req.routeParams?.id ?? '')
      // Залишок до сплати показує й вікно надходження (В29), тому він є й тоді, коли кнопка неактивна.
      const order = await req.payload.findByID({ collection: 'orders', id, depth: 0, req })
      const { dueBani } = await getOrderDueBani(req, order)
      // Відсоток галочки «Доставка %»: manager налаштувань обліку не читає.
      const carrierFeeBp = await getCarrierFeeBp(req)
      try {
        await planAcceptPayment(req, id)
        return Response.json({ available: true, dueBani, carrierFeeBp })
      } catch (error) {
        if (error instanceof APIError && error.status === 409) {
          return Response.json({ available: false, message: error.message, dueBani, carrierFeeBp })
        }
        throw error
      }
    }),
}
