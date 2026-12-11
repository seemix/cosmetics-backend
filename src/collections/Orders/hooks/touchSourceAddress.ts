import type { CollectionAfterChangeHook } from 'payload'

import { relationID } from '@/services/orders/orderState'

/**
 * Позначає, коли адресу клієнта востаннє взято в замовлення (В28, N5): `addresses.lastUsedAt`.
 * Спрацьовує на створенні замовлення з `sourceAddress` і на зміні `sourceAddress`; пише в транзакції `req`.
 * Видалену адресу пропускає: знімок у замовленні лишається й без неї.
 */
export const touchSourceAddress: CollectionAfterChangeHook = async ({ doc, previousDoc, operation, req }) => {
  const id = relationID(doc.sourceAddress)
  if (id === null) return doc
  if (operation === 'update' && relationID(previousDoc?.sourceAddress) === id) return doc

  const { totalDocs } = await req.payload.count({ collection: 'addresses', where: { id: { equals: id } }, req })
  if (totalDocs === 0) return doc

  await req.payload.update({
    collection: 'addresses',
    id,
    data: { lastUsedAt: new Date().toISOString() },
    depth: 0,
    req,
  })

  return doc
}
