import { APIError, type Endpoint, type PayloadRequest } from 'payload'

import { checkRole } from '@/access/utilities'
import type { CustomerMove } from '@/payload-types'

export type OrderPaymentRow = {
  id: string
  date: string
  kind: CustomerMove['kind']
  orderDeltaBani: number
  docCollection: string
  docId: string
  docNumber: string | null
  /** Чи може поточний користувач відкрити документ-джерело. */
  linkable: boolean
}

/** Ключі `<колекція>/<id>` тих документів-джерел, які користувач може читати за правами їхніх колекцій. */
const readableDocs = async (req: PayloadRequest, moves: CustomerMove[]): Promise<Set<string>> => {
  const byCollection = new Map<string, Set<string>>()
  for (const { docCollection, docId } of moves) {
    if (!(docCollection in req.payload.collections)) continue
    byCollection.set(docCollection, (byCollection.get(docCollection) ?? new Set()).add(docId))
  }

  const readable = new Set<string>()
  // Послідовно: усі запити йдуть у межах одного `req`.
  for (const [collection, ids] of byCollection) {
    const { docs } = await req.payload.find({
      collection: collection as 'cash-operations',
      where: { id: { in: [...ids] } },
      depth: 0,
      pagination: false,
      select: {},
      user: req.user,
      overrideAccess: false,
      // Без права на колекцію порожній результат замість 403.
      disableErrors: true,
      req,
    })
    for (const doc of docs) readable.add(`${collection}/${doc.id}`)
  }

  return readable
}

/**
 * Рухи оплати замовлення з журналу `customer-moves` (В24). Журнал читає лише admin, а таблицю в
 * замовленні бачить і manager, тому ендпоінт сам перевіряє роль і читає з `overrideAccess: true`.
 * Посилання на документ-джерело лише там, де користувач має до нього доступ (manager: В19).
 */
export const getOrderPayments: Endpoint = {
  path: '/:id/payments',
  method: 'get',

  handler: async (req: PayloadRequest): Promise<Response> => {
    try {
      if (!checkRole(['admin', 'manager'], req.user)) return Response.json({ message: 'Forbidden' }, { status: 403 })

      const id = String(req.routeParams?.id ?? '')
      await req.payload.findByID({ collection: 'orders', id, depth: 0, select: {}, req })

      const { docs: moves } = await req.payload.find({
        collection: 'customer-moves',
        where: { order: { equals: id }, orderDeltaBani: { not_equals: 0 } },
        sort: ['date', 'createdAt'],
        depth: 0,
        pagination: false,
        overrideAccess: true,
        req,
      })
      const readable = await readableDocs(req, moves)

      const rows: OrderPaymentRow[] = moves.map((move) => ({
        id: String(move.id),
        date: move.date,
        kind: move.kind,
        orderDeltaBani: move.orderDeltaBani,
        docCollection: move.docCollection,
        docId: move.docId,
        docNumber: move.docNumber ?? null,
        linkable: readable.has(`${move.docCollection}/${move.docId}`),
      }))

      return Response.json({ rows })
    } catch (error) {
      if (error instanceof APIError) {
        return Response.json({ message: error.message }, { status: error.status })
      }
      req.payload.logger.error({ err: error, msg: 'getOrderPayments failed' })
      return Response.json({ message: 'Internal error' }, { status: 500 })
    }
  },
}
