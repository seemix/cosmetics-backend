import type { Endpoint, PayloadRequest } from 'payload'

import { checkRole } from '@/access/utilities'
import { getNovaPostClient, type NovaPostClient } from '@/services/novapost/client'
import { checkCodStatus } from '@/services/novapost/cod'
import { NovaPostError } from '@/services/novapost/errors'

type Options = {
  /** Підміна клієнта в тестах; типово спільний клієнт з env. */
  getClient?: () => NovaPostClient
  now?: () => number
}

const fail = (status: number, code: string, message: string) => Response.json({ code, message }, { status })

/**
 * `POST /api/orders/:id/shipment/cod`: перевірити накладений платіж за ТТН замовлення — чи заплатив отримувач
 * і чи зарахований переказ відправнику (статуси Nova Post 10, 11). Окремо від трекінгу доставки, який після
 * статусу 9 не оновлюється.
 * Доступ (явна перевірка, D7): admin і manager; роль перевіряється першою.
 * Відповідь `{ refreshed, cod: { ttn, codStatus, codAmount, codCheckedAt } }`; `refreshed: false` — переказ уже
 * отримано, Nova Post не питали. Помилки: 401; 403; 404 `ORDER_NOT_FOUND`; 409 `NO_TTN`;
 * 404 `SHIPMENT_NOT_FOUND`; 502 `NOVA_POST_UNAVAILABLE`.
 */
export const createCheckShipmentCodEndpoint = ({ getClient = getNovaPostClient, now = Date.now }: Options = {}): Endpoint => ({
  path: '/:id/shipment/cod',
  method: 'post',

  handler: async (req: PayloadRequest): Promise<Response> => {
    const user = req.user
    if (!user) return fail(401, 'UNAUTHORIZED', 'Unauthorized')
    if (!checkRole(['admin', 'manager'], user)) return fail(403, 'FORBIDDEN', 'Forbidden')

    const id = String(req.routeParams?.id ?? '')
    const order = id
      ? await req.payload.findByID({
          collection: 'orders',
          id,
          depth: 0,
          disableErrors: true,
          overrideAccess: false,
          user,
          select: { shipment: true },
          req,
        })
      : null
    if (!order) return fail(404, 'ORDER_NOT_FOUND', 'Order not found')

    try {
      const outcome = await checkCodStatus({ req, order, client: getClient(), now })

      if (outcome.result === 'noTtn') return fail(409, 'NO_TTN', 'The order has no waybill number')
      if (outcome.result === 'notFound') {
        return Response.json(
          { code: 'SHIPMENT_NOT_FOUND', message: 'Nova Post has no shipment with this number', cod: outcome.cod },
          { status: 404 },
        )
      }

      return Response.json({ refreshed: outcome.result === 'updated', cod: outcome.cod })
    } catch (error) {
      if (!(error instanceof NovaPostError)) throw error

      req.payload.logger.error({ err: error, msg: 'Nova Post shipment request failed' })
      return fail(502, 'NOVA_POST_UNAVAILABLE', 'Nova Post is temporarily unavailable')
    }
  },
})

export const checkShipmentCod = createCheckShipmentCodEndpoint()
