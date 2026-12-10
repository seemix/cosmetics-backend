import { addDataAndFileToRequest, APIError, type Endpoint, type PayloadRequest } from 'payload'

import type { Order } from '@/payload-types'
import { checkRole } from '@/access/utilities'
import { SHIP_CREDIT_CONTEXT_KEY } from '@/collections/Orders/hooks/guardOrderSettlement'
import { customT, type CustomTranslationsKeys } from '@/i18n'
import { runInTransaction } from '@/services/documents/documentLifecycle'
import { getCustomerAdvanceBani } from '@/services/finance/customerBalance.service'
import { getOrderRevenueBani } from '@/services/finance/orderPayments.service'
import { flushAfterCommit, openAfterCommitQueue } from '@/services/notifications/afterCommit'
import { isOrderAwaitingPosting, relationID } from '@/services/orders/orderState'
import { errorResponse } from '@/utilities/errorResponse'
import { formatMDL } from '@/utilities/money'

/** Вибір у вікні «Зберегти і провести» (В24): оплата в касу й/або кредит на залишок. */
export type ShipOptions = {
  payment?: { account: string; amountBani: number }
  credit?: boolean
}

const fail = (req: PayloadRequest, key: CustomTranslationsKeys, status: number, variables?: Record<string, string>): never => {
  throw new APIError(customT(req.t)(key, variables), status, undefined, true)
}

/** Поле `ship` з тіла форми; неправильні значення дають 400 з переліком полів. */
const parseShip = (req: PayloadRequest, value: unknown): ShipOptions => {
  if (value === undefined || value === null) return {}
  if (typeof value !== 'object') fail(req, 'custom:error:orderShipInvalid', 400, { fields: 'ship' })

  const { payment, credit } = value as { payment?: unknown; credit?: unknown }
  const invalid: string[] = []
  if (credit !== undefined && typeof credit !== 'boolean') invalid.push('ship.credit')

  let parsed: ShipOptions['payment']
  if (payment !== undefined && payment !== null) {
    const { account, amountBani } = payment as { account?: unknown; amountBani?: unknown }
    if (typeof account !== 'string' || !account) invalid.push('ship.payment.account')
    if (typeof amountBani !== 'number' || !Number.isInteger(amountBani) || amountBani <= 0) invalid.push('ship.payment.amountBani')
    parsed = { account: String(account), amountBani: Number(amountBani) }
  }
  if (invalid.length > 0) fail(req, 'custom:error:orderShipInvalid', 400, { fields: invalid.join(', ') })

  return { payment: parsed, credit: credit === true }
}

/**
 * Оплата для `saveAndShipOrder`: як у `ShipOptions`, але без суми оплачується весь залишок
 * (після сплаченого й авансу клієнта). Так проводить «Швидка продажа», де суму рахує сервер.
 */
export type ShipPlan = {
  payment?: { account: string; amountBani?: number }
  credit?: boolean
}

/**
 * «Зберегти і провести» (В24, дизайн, розд. 6.6): дані форми, оплата й відвантаження в одній
 * транзакції, при помилці не зберігається нічого.
 * Замовлення пишеться Local API від імені користувача (`overrideAccess: false`), тож field access і
 * хуки діють як при звичайному збереженні. Кроки:
 * a) create (статус `pending` або `backorder`) чи update без переходу в `shipped`;
 * b) оплата: проведене надходження `customer_receipt` на замовлення, не більше за залишок;
 * c) `status → shipped`, з дозволом кредиту в `req.context`, якщо обрано (`guardOrderSettlement`).
 * Сповіщення про замовлення йдуть один раз після коміту (`sendNewOrderNotification`).
 * Роль користувача перевіряє викликач.
 */
export const saveAndShipOrder = async (
  req: PayloadRequest,
  { mode, form, ship, id: orderId }: { mode: 'create' | 'update'; form: Record<string, unknown>; ship: ShipPlan; id?: string },
): Promise<Order> => {
  const as = { user: req.user, overrideAccess: false, depth: 0, req } as const

  const { afterCommit, doc } = await runInTransaction(req, async () => {
    const afterCommit = openAfterCommitQueue(req)
    delete req.context[SHIP_CREDIT_CONTEXT_KEY]

    // a) Правки форми; відвантаження окремим кроком після оплати.
    let id: string
    if (mode === 'create') {
      const status = form.status === 'backorder' ? 'backorder' : 'pending'
      id = String((await req.payload.create({ collection: 'orders', data: { ...form, status } as never, ...as })).id)
    } else {
      id = String(orderId ?? '')
      const data = { ...form }
      if (data.status === 'shipped') delete data.status
      await req.payload.update({ collection: 'orders', id, data: data as never, ...as })
    }

    const order = await req.payload.findByID({ collection: 'orders', id, depth: 0, overrideAccess: true, req })
    const number = order.orderNumber ?? id
    if (!isOrderAwaitingPosting(order) || order.status === 'cancelled') {
      fail(req, 'custom:error:orderShipNotAllowed', 409, { order: number })
    }

    // b) Оплата: не більше за залишок після сплаченого й авансу клієнта (переплата заборонена).
    if (ship.payment) {
      const customer = relationID(order.customer)
      const advanceBani = customer ? await getCustomerAdvanceBani(req, customer) : 0
      const remainingBani = getOrderRevenueBani(order) - (order.paidBani ?? 0) - advanceBani
      const amountBani = ship.payment.amountBani ?? Math.max(remainingBani, 0)
      if (amountBani > remainingBani) {
        fail(req, 'custom:error:paymentOverpaid', 409, {
          order: number,
          requested: formatMDL(amountBani),
          remaining: formatMDL(Math.max(remainingBani, 0)),
        })
      }

      if (amountBani > 0) {
        const draft = await req.payload.create({
          collection: 'cash-operations',
          data: {
            type: 'customer_receipt',
            status: 'draft',
            operationDate: new Date().toISOString(),
            account: ship.payment.account,
            order: id,
            amountBani,
            comment: `${number}: ${formatMDL(amountBani)}`,
          },
          ...as,
        })
        await req.payload.update({ collection: 'cash-operations', id: draft.id, data: { status: 'posted' }, ...as })
      }
    }

    // c) Відвантаження й проведення.
    req.context[SHIP_CREDIT_CONTEXT_KEY] = ship.credit === true
    try {
      await req.payload.update({ collection: 'orders', id, data: { status: 'shipped' }, ...as })
    } finally {
      delete req.context[SHIP_CREDIT_CONTEXT_KEY]
    }

    const doc = await req.payload.findByID({ collection: 'orders', id, ...as })
    return { afterCommit, doc }
  })

  await flushAfterCommit(req, afterCommit)
  return doc
}

/**
 * Ендпоінт «Зберегти і провести» (`saveAndShipOrder`). Тіло як у форми Payload (`_payload` з даними
 * документа) плюс `ship` (`ShipOptions`), відповідь як у стандартного create/update (`{ doc, message }`).
 */
const shipHandler =
  (mode: 'create' | 'update') =>
  async (req: PayloadRequest): Promise<Response> => {
    try {
      if (!checkRole(['admin', 'manager'], req.user)) return Response.json({ message: 'Forbidden' }, { status: 403 })

      await addDataAndFileToRequest(req)
      const { ship: rawShip, ...form } = { ...(req.data as Record<string, unknown> | undefined) }
      const ship = parseShip(req, rawShip)
      const id = mode === 'update' ? String(req.routeParams?.id ?? '') : undefined
      const doc = await saveAndShipOrder(req, { mode, form, ship, id })

      return Response.json(
        { doc, message: customT(req.t)('custom:orderForm:shipped', { order: doc.orderNumber ?? String(doc.id) }) },
        { status: mode === 'create' ? 201 : 200 },
      )
    } catch (error) {
      return errorResponse(req, error, 'shipOrder')
    }
  }

/** `POST /api/orders/ship`: нове замовлення з форми, оплата й відвантаження за один запит. */
export const shipNewOrder: Endpoint = { path: '/ship', method: 'post', handler: shipHandler('create') }

/** `POST /api/orders/:id/ship`: правки наявного замовлення, оплата й відвантаження за один запит. */
export const shipExistingOrder: Endpoint = { path: '/:id/ship', method: 'post', handler: shipHandler('update') }

/**
 * `GET /api/orders/ship-preview?customer=<id>`: доступний аванс клієнта для вікна «Зберегти і провести»
 * (клієнт з форми, тож працює й для нового замовлення). Баланси читає лише admin, тому роль
 * перевіряється явно (D7), а читання йде з `overrideAccess`. Без клієнта (гість) аванс 0.
 * Суми й залишок вікно рахує з форми; остаточна перевірка на сервері при проведенні.
 */
export const shipPreview: Endpoint = {
  path: '/ship-preview',
  method: 'get',

  handler: async (req: PayloadRequest): Promise<Response> => {
    try {
      if (!checkRole(['admin', 'manager'], req.user)) return Response.json({ message: 'Forbidden' }, { status: 403 })

      const customer = typeof req.query?.customer === 'string' ? req.query.customer : ''
      if (!customer) return Response.json({ advanceBani: 0 })
      if (!/^[0-9a-f]{24}$/i.test(customer)) fail(req, 'custom:error:orderShipInvalid', 400, { fields: 'customer' })

      const { docs } = await req.payload.find({
        collection: 'customer-balances',
        where: { customer: { equals: customer } },
        limit: 1,
        depth: 0,
        overrideAccess: true,
        req,
      })

      return Response.json({ advanceBani: docs[0]?.balanceBani ?? 0 })
    } catch (error) {
      return errorResponse(req, error, 'shipPreview')
    }
  },
}
