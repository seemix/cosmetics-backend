import type { CollectionBeforeChangeHook } from 'payload'

/**
 * Службові поля відправлення за номером декларації (В28, N7). Коли `shipment.ttn` з'явився, змінився
 * чи зник, статус і ідентифікатор попереднього номера стираються (інакше трекінг показував би чужий статус),
 * а `carrier` і `createdVia` ставляться за наявністю номера. Якщо номер той самий, нічого не змінюється.
 */
export const applyShipment: CollectionBeforeChangeHook = ({ data, originalDoc }) => {
  const shipment = data?.shipment
  if (!shipment || shipment.ttn === undefined) return data

  const ttn = shipment.ttn || null
  if (ttn === (originalDoc?.shipment?.ttn || null)) return data

  data.shipment = {
    ...shipment,
    carrier: ttn ? 'novapost' : null,
    createdVia: ttn ? 'manual' : null,
    ttnRef: null,
    statusCode: null,
    statusText: null,
    statusUpdatedAt: null,
  }
  return data
}
