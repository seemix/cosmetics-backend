import { MigrateDownArgs, MigrateUpArgs } from '@payloadcms/db-mongodb'

/**
 * Статус замовлення `paid` прибрано (В24): оплата живе лише в `paidBani` і `paymentState`.
 * Замовлення в `paid` стають `pending` сирим updateMany, без хуків: `pending` і `paid` обидва
 * тримали резерв (В23), тож знімок резерву, `stock-balances.reserved` і стан оплати не змінюються.
 * Ідемпотентна: повторний запуск не знаходить жодного `paid`.
 */
export async function up({ payload, session }: MigrateUpArgs): Promise<void> {
  const orders = payload.db.collections.orders

  const result = await orders.collection.updateMany({ status: 'paid' }, { $set: { status: 'pending' } }, { session })

  payload.logger.info(`remove paid status: ${result.modifiedCount} orders moved from paid to pending`)
}

/** Відкату немає: які замовлення були в `paid`, не збережено, а статусу `paid` у схемі більше немає. */
export async function down({ payload }: MigrateDownArgs): Promise<void> {
  payload.logger.info('remove paid status: down does nothing, orders stay in pending')
}
