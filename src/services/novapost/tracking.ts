import type { PayloadRequest } from 'payload'

import type { Order } from '@/payload-types'

import type { NovaPostClient } from './client'
import { NovaPostError } from './errors'
import { isFinalStatus } from './statuses'
import { normalizeTtn } from './ttn'

/** Як довго збережений статус вважається свіжим (Q9): частіше Nova Post не питаємо. */
export const TRACKING_CACHE_MS = 30 * 60_000

/**
 * Ключ `req.context` запису статусу: зберігається лише група `shipment`, тож сповіщення про зміну
 * замовлення (Telegram) не потрібне.
 */
export const SHIPMENT_STATUS_CONTEXT = 'shipmentStatusRefresh'

export type ShipmentStatus = {
  ttn: string | null
  statusCode: string | null
  statusText: string | null
  statusUpdatedAt: string | null
}

export type RefreshShipmentResult =
  /** У замовленні немає номера декларації. */
  | { result: 'noTtn' }
  /** Статус свіжий або кінцевий: API не викликався. */
  | { result: 'cached'; shipment: ShipmentStatus }
  /** Статус оновлено з API. */
  | { result: 'updated'; shipment: ShipmentStatus }
  /** Nova Post не знає номера (ще не зареєстрований або помилка в номері); збережене не змінюється. */
  | { result: 'notFound'; shipment: ShipmentStatus }

type Options = {
  req: PayloadRequest
  order: Pick<Order, 'id' | 'shipment'>
  client: NovaPostClient
  now?: () => number
}

const toShipmentStatus = (shipment: Order['shipment']): ShipmentStatus => ({
  ttn: shipment?.ttn || null,
  statusCode: shipment?.statusCode || null,
  statusText: shipment?.statusText || null,
  statusUpdatedAt: shipment?.statusUpdatedAt || null,
})

const isFresh = (statusUpdatedAt: string | null, now: number) => {
  const time = statusUpdatedAt ? Date.parse(statusUpdatedAt) : NaN
  return Number.isFinite(time) && now - time < TRACKING_CACHE_MS
}

/**
 * Трекінг на вимогу (В28, N8): статус відправлення за номером декларації замовлення.
 * Кешований (молодший за 30 хв) або кінцевий статус повертається без запиту до API.
 * Запит — `GET /shipments/tracking/history` (без ПІБ отримувача); статус — останній запис історії.
 * Пише лише `shipment.statusCode/statusText/statusUpdatedAt` через Local API з `req`: статус замовлення,
 * оплата й облік не змінюються (Q10, Q11). Помилки API (`NovaPostError`, крім 404) кидаються далі.
 */
export async function refreshShipmentStatus({ req, order, client, now = Date.now }: Options): Promise<RefreshShipmentResult> {
  const stored = toShipmentStatus(order.shipment)
  const ttn = normalizeTtn(stored.ttn)
  if (!ttn) return { result: 'noTtn' }

  if (isFinalStatus(stored.statusCode) || isFresh(stored.statusUpdatedAt, now())) {
    return { result: 'cached', shipment: stored }
  }

  let history
  try {
    const items = await client.getTracking([ttn])
    history = items.find((item) => normalizeTtn(item.number) === ttn) ?? (items.length === 1 ? items[0] : undefined)
  } catch (error) {
    if (error instanceof NovaPostError && error.kind === 'http' && error.status === 404) {
      return { result: 'notFound', shipment: stored }
    }
    throw error
  }

  const last = history?.history_tracking?.at(-1)
  if (!last || last.code === undefined || last.code === null) return { result: 'notFound', shipment: stored }

  const updated = await req.payload.update({
    collection: 'orders',
    id: order.id,
    data: {
      shipment: {
        statusCode: String(last.code),
        statusText: last.code_name?.trim() || null,
        statusUpdatedAt: new Date(now()).toISOString(),
      },
    },
    depth: 0,
    context: { [SHIPMENT_STATUS_CONTEXT]: true },
    req,
  })

  return { result: 'updated', shipment: toShipmentStatus(updated.shipment) }
}
