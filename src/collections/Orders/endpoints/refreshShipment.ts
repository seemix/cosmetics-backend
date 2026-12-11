import type { Endpoint, PayloadRequest } from 'payload'

import { checkRole } from '@/access/utilities'
import { getNovaPostClient, type NovaPostClient } from '@/services/novapost/client'
import { NovaPostError } from '@/services/novapost/errors'
import { isFinalStatus, shipmentStatusLabel } from '@/services/novapost/statuses'
import { refreshShipmentStatus, type ShipmentStatus } from '@/services/novapost/tracking'

type Options = {
  /** Підміна клієнта в тестах; типово спільний клієнт з env. */
  getClient?: () => NovaPostClient
  now?: () => number
}

const idOf = (value: unknown) =>
  value && typeof value === 'object' ? String((value as { id: unknown }).id) : value == null ? null : String(value)

/** Відповідь: збережений статус і назва за кодом мовою запиту (Q18: у API немає російської). */
const present = (req: PayloadRequest, shipment: ShipmentStatus) => ({
  ttn: shipment.ttn,
  statusCode: shipment.statusCode,
  statusText: shipmentStatusLabel(req.t, shipment.statusCode, shipment.statusText),
  statusUpdatedAt: shipment.statusUpdatedAt,
  final: isFinalStatus(shipment.statusCode),
})

/**
 * `POST /api/orders/:id/shipment/refresh` (В28, N8): оновити статус доставки за ТТН.
 * Доступ (явна перевірка, D7): admin, manager або власник замовлення; чуже замовлення — 404.
 * Відповідь `{ refreshed, shipment: { ttn, statusCode, statusText, statusUpdatedAt, final } }`;
 * `refreshed: false` — повернуто збережене (свіже до 30 хв або кінцеве).
 * Помилки: 401; 404 `ORDER_NOT_FOUND`; 409 `NO_TTN`; 404 `SHIPMENT_NOT_FOUND` (Nova Post не знає номера);
 * 502 `NOVA_POST_UNAVAILABLE`. Публічні відповіді: стабільний `code` і англійський `message`.
 */
export const createRefreshShipmentEndpoint = ({ getClient = getNovaPostClient, now = Date.now }: Options = {}): Endpoint => ({
  path: '/:id/shipment/refresh',
  method: 'post',

  handler: async (req: PayloadRequest): Promise<Response> => {
    const user = req.user
    if (!user) return Response.json({ code: 'UNAUTHORIZED', message: 'Unauthorized' }, { status: 401 })

    const notFound = () => Response.json({ code: 'ORDER_NOT_FOUND', message: 'Order not found' }, { status: 404 })

    const id = String(req.routeParams?.id ?? '')
    const order = id
      ? await req.payload.findByID({
          collection: 'orders',
          id,
          depth: 0,
          disableErrors: true,
          overrideAccess: false,
          user,
          select: { customer: true, shipment: true },
          req,
        })
      : null
    if (!order) return notFound()

    const staff = checkRole(['admin', 'manager'], user)
    if (!staff && idOf(order.customer) !== String(user.id)) return notFound()

    try {
      const outcome = await refreshShipmentStatus({ req, order, client: getClient(), now })

      if (outcome.result === 'noTtn') {
        return Response.json({ code: 'NO_TTN', message: 'The order has no waybill number' }, { status: 409 })
      }
      if (outcome.result === 'notFound') {
        return Response.json(
          { code: 'SHIPMENT_NOT_FOUND', message: 'Nova Post has no shipment with this number', shipment: present(req, outcome.shipment) },
          { status: 404 },
        )
      }

      return Response.json({ refreshed: outcome.result === 'updated', shipment: present(req, outcome.shipment) })
    } catch (error) {
      if (!(error instanceof NovaPostError)) throw error

      req.payload.logger.error({ err: error, msg: 'Nova Post tracking request failed' })
      return Response.json({ code: 'NOVA_POST_UNAVAILABLE', message: 'Nova Post is temporarily unavailable' }, { status: 502 })
    }
  },
})

export const refreshShipment = createRefreshShipmentEndpoint()
