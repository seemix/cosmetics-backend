import type { PayloadRequest } from 'payload'

import type { Order } from '@/payload-types'

import type { NovaPostClient } from './client'
import { NovaPostError } from './errors'
import type { CodStatus } from './statuses'
import { SHIPMENT_STATUS_CONTEXT } from './tracking'
import { normalizeTtn } from './ttn'
import type { NovaPostShipmentDetails } from './types'

/** Коди трекінгу переказу накладеного платежу (нотатки N0, розд. 5.1). */
const COD_SENT_CODE = '10'
const COD_RECEIVED_CODE = '11'

export type CodCheck = {
  ttn: string | null
  codStatus: CodStatus | null
  codAmount: number | null
  codCheckedAt: string | null
}

export type CheckCodResult =
  /** У замовленні немає номера декларації. */
  | { result: 'noTtn' }
  /** Переказ уже отримано: API не викликався. */
  | { result: 'cached'; cod: CodCheck }
  /** Стан оновлено з API. */
  | { result: 'updated'; cod: CodCheck }
  /** Nova Post не знає номера; збережене не змінюється. */
  | { result: 'notFound'; cod: CodCheck }

const toCodCheck = (shipment: Order['shipment']): CodCheck => ({
  ttn: shipment?.ttn || null,
  codStatus: (shipment?.codStatus as CodStatus | null | undefined) || null,
  codAmount: typeof shipment?.codAmount === 'number' ? shipment.codAmount : null,
  codCheckedAt: shipment?.codCheckedAt || null,
})

/** Стан накладеного платежу з картки відправлення Nova Post. */
export const codStatusOf = (details: NovaPostShipmentDetails): { status: CodStatus; amount: number | null } => {
  const cod = details.services?.find((service) => service.service_code === 'COD')
  if (!cod) return { status: 'none', amount: null }

  const amount = typeof cod.amount === 'number' ? cod.amount : null
  const codes = new Set(
    [...(details.tracking ?? []).map((event) => event.code), details.onlineTracking?.tracking_status_code]
      .filter((code) => code !== undefined && code !== null)
      .map(String),
  )
  if (codes.has(COD_RECEIVED_CODE)) return { status: 'received', amount }
  if (codes.has(COD_SENT_CODE)) return { status: 'sent', amount }
  return { status: cod.payment_status === 'Paid' ? 'collected' : 'awaiting', amount }
}

type Options = {
  req: PayloadRequest
  order: Pick<Order, 'id' | 'shipment'>
  client: NovaPostClient
  now?: () => number
}

/**
 * Окрема перевірка зарахування накладеного платежу за ТТН замовлення: `GET /shipments?numbers[]=…`,
 * послуга `COD` і статуси 10/11 в історії. Трекінг доставки (`refreshShipmentStatus`) після статусу 9
 * Nova Post не питає, тож переказ перевіряється тут, незалежно від нього.
 * Пише лише `shipment.codStatus/codAmount/codCheckedAt` через Local API з `req`; статус замовлення, оплата
 * й облік не змінюються: гроші, як і раніше, вносять касовою операцією (Q11).
 * Помилки API (`NovaPostError`, крім 404) кидаються далі.
 */
export async function checkCodStatus({ req, order, client, now = Date.now }: Options): Promise<CheckCodResult> {
  const stored = toCodCheck(order.shipment)
  const ttn = normalizeTtn(stored.ttn)
  if (!ttn) return { result: 'noTtn' }

  if (stored.codStatus === 'received') return { result: 'cached', cod: stored }

  let details: NovaPostShipmentDetails | null
  try {
    details = await client.getShipment(ttn)
  } catch (error) {
    if (error instanceof NovaPostError && error.kind === 'http' && error.status === 404) {
      return { result: 'notFound', cod: stored }
    }
    throw error
  }
  if (!details) return { result: 'notFound', cod: stored }

  const { status, amount } = codStatusOf(details)

  const updated = await req.payload.update({
    collection: 'orders',
    id: order.id,
    data: {
      shipment: {
        codStatus: status,
        // Сума довідкова (Q11); для декларації без накладеного платежу збережена лишається як була.
        ...(amount !== null ? { codAmount: amount } : {}),
        codCheckedAt: new Date(now()).toISOString(),
      },
    },
    depth: 0,
    context: { [SHIPMENT_STATUS_CONTEXT]: true },
    req,
  })

  return { result: 'updated', cod: toCodCheck(updated.shipment) }
}
