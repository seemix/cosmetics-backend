import type { CollectionBeforeChangeHook } from 'payload'

import { SHIPMENT_API_CONTEXT } from '@/services/novapost/shipments'

/**
 * Службові поля відправлення за номером декларації (В28, N7). Коли `shipment.ttn` з'явився, змінився
 * чи зник, статус, ідентифікатор, сума й стан накладеного платежу попереднього номера стираються (інакше трекінг
 * показував би чужий статус), а `carrier` і `createdVia` ставляться за наявністю номера. Якщо номер той самий,
 * нічого не змінюється. Декларацію, створену чи анульовану через API (N10, контекст `SHIPMENT_API_CONTEXT`),
 * сервіс записує сам, і хук її не змінює.
 */
export const applyShipment: CollectionBeforeChangeHook = ({ context, data, originalDoc }) => {
  if (context?.[SHIPMENT_API_CONTEXT]) return data

  const shipment = data?.shipment
  if (!shipment || shipment.ttn === undefined) return data

  const ttn = shipment.ttn || null
  if (ttn === (originalDoc?.shipment?.ttn || null)) return data

  data.shipment = {
    ...shipment,
    carrier: ttn ? 'novapost' : null,
    createdVia: ttn ? 'manual' : null,
    ttnRef: null,
    codAmount: null,
    codStatus: null,
    codCheckedAt: null,
    statusCode: null,
    statusText: null,
    statusUpdatedAt: null,
  }
  return data
}
