import type { Endpoint, PayloadRequest } from 'payload'

import { checkRole } from '@/access/utilities'

/**
 * Знімає позначку «непрочитане», коли admin чи manager відкриває замовлення.
 * Пише напряму в БД: відкриття не є зміною замовлення, тож хуки обліку не запускаються
 * і `updatedAt` лишається тим самим.
 */
export const markOrderRead: Endpoint = {
  path: '/:id/read',
  method: 'post',

  handler: async (req: PayloadRequest): Promise<Response> => {
    if (!req.user || !checkRole(['admin', 'manager'], req.user)) {
      return Response.json({ message: 'Forbidden' }, { status: 403 })
    }

    const id = String(req.routeParams?.id ?? '')
    const order = await req.payload.findByID({
      collection: 'orders',
      id,
      depth: 0,
      disableErrors: true,
      overrideAccess: false,
      user: req.user,
      req,
    })
    if (!order) return Response.json({ message: 'Not found' }, { status: 404 })

    if (order.unread) {
      await req.payload.db.updateOne({
        collection: 'orders',
        id,
        data: { unread: false, updatedAt: null },
        req,
      })
    }

    return Response.json({ success: true })
  },
}
