import { MigrateDownArgs, MigrateUpArgs } from '@payloadcms/db-mongodb'

import { allocateAdvanceToOrder, getCustomerAdvanceBani } from '@/services/finance/customerBalance.service'
import { getOrderRevenueBani, type PaymentOrder } from '@/services/finance/orderPayments.service'

type ObjectIdLike = { toString(): string }
type OrderDoc = PaymentOrder & { _id: ObjectIdLike; customer?: ObjectIdLike | null }
type ReceiptDoc = {
  _id: ObjectIdLike
  number?: string
  amountBani: number
  operationDate: Date
  order: ObjectIdLike
  customer?: ObjectIdLike | null
}

/**
 * Старі передоплати (В25). До В25 проведене надходження клієнта з вказаним невідвантаженим
 * замовленням лягало на аванс, а замовлення лишалося «Не оплачено» до відвантаження. Тепер така
 * оплата йде в замовлення одразу, і міграція доводить старі дані до того самого стану.
 *
 * Для кожного проведеного (не сторнованого) `customer_receipt` по невідвантаженому нескасованому
 * замовленню клієнта, від найстарішого: у замовлення переходить сума надходження, ще не розподілена
 * по замовленнях (рухи `allocation` цього документа), але не більше за залишок до виручки
 * й не більше за поточний аванс клієнта (аванс могли вже повернути чи розподілити). Рух `allocation`
 * пишеться від імені надходження датою операції. Аванс, не пов'язаний із замовленням (без
 * `order`, початкові аванси), не чіпається: його, як і раніше, погасить відвантаження.
 * Ідемпотентна: повторний запуск бачить уже розподілені суми й нічого не змінює.
 */
export async function up({ payload, req, session }: MigrateUpArgs): Promise<void> {
  const orders = payload.db.collections.orders.collection

  const awaiting = await orders
    .find<OrderDoc>(
      {
        status: { $ne: 'cancelled' },
        customer: { $ne: null },
        'accounting.stockTracked': true,
        'accounting.stockPostedAt': null,
      },
      { session, projection: { _id: 1 } },
    )
    .toArray()
  if (awaiting.length === 0) {
    payload.logger.info('allocate customer prepayments: no orders awaiting shipment')
    return
  }

  const receipts = await payload.db.collections['cash-operations'].collection
    .find<ReceiptDoc>(
      { type: 'customer_receipt', status: 'posted', order: { $in: awaiting.map((order) => order._id) } },
      { session, sort: { operationDate: 1, _id: 1 } },
    )
    .toArray()

  const moves = payload.db.collections['customer-moves']
  const changed: string[] = []

  for (const receipt of receipts) {
    const order = await orders.findOne<OrderDoc>({ _id: receipt.order }, { session })
    if (!order?.customer) continue
    // Клієнт надходження береться з замовлення (validateOperation); інший означає ручну правку даних.
    if (receipt.customer && String(receipt.customer) !== String(order.customer)) continue

    const customer = String(order.customer)
    const [allocated] = await moves
      .aggregate<{ total: number }>([
        { $match: { kind: 'allocation', docCollection: 'cash-operations', docId: String(receipt._id) } },
        { $group: { _id: null, total: { $sum: '$orderDeltaBani' } } },
      ])
      .session(session ?? null)

    const amountBani = Math.min(
      receipt.amountBani - (allocated?.total ?? 0),
      getOrderRevenueBani(order) - (Number(order.paidBani) || 0),
      await getCustomerAdvanceBani(req, customer),
    )
    if (amountBani <= 0) continue

    await allocateAdvanceToOrder(req, {
      customer,
      order: String(order._id),
      amountBani,
      doc: { collection: 'cash-operations', id: String(receipt._id), number: receipt.number },
      date: new Date(receipt.operationDate),
    })
    changed.push(`${order.orderNumber ?? String(order._id)} +${amountBani}`)
  }

  payload.logger.info(
    `allocate customer prepayments: ${changed.length} allocations${changed.length ? `: ${changed.join(', ')}` : ''}`,
  )
}

/**
 * Відкату немає: рухи `allocation` міграції не відрізнити від створених проведенням, а повернення
 * оплати на аванс зробить скасування замовлення чи сторно надходження.
 */
export async function down({ payload }: MigrateDownArgs): Promise<void> {
  payload.logger.info('allocate customer prepayments: down does nothing, prepayments stay in orders')
}
