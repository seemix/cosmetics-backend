import { addDataAndFileToRequest, type Endpoint, type PayloadRequest } from 'payload'

import { checkRole } from '@/access/utilities'
import { deliveryMethodOf } from '@/collections/Addresses/deliveryTypes'
import { getNovaPostShipmentsClient, type NovaPostClient, type NovaPostPrintDocument } from '@/services/novapost/client'
import { NovaPostError } from '@/services/novapost/errors'
import {
  buildShipmentRequest,
  cancelOrderShipment,
  createOrderShipment,
  defaultSenderDivision,
  parseShipmentOptions,
  senderDivisionLabel,
  type DeliverySettingsData,
  type ShipmentOptions,
} from '@/services/novapost/shipments'
import { toBani } from '@/utilities/money'

const fromBani = (bani: number) => bani / 100

type Options = {
  /** Підміна клієнта в тестах; типово клієнт запису з env (у розробці — sandbox). */
  getClient?: () => NovaPostClient
}

const PATH = '/:id/shipment'

const fail = (status: number, code: string, message: string, extra: Record<string, unknown> = {}) =>
  Response.json({ code, message, ...extra }, { status })

const MESSAGES = {
  QUICK_SALE: 'A quick sale order is handed over on the spot: no waybill',
  NOT_NOVAPOST: 'The order delivery method is not Nova Post',
  SENDER_NOT_CONFIGURED: 'Fill in the sender in the delivery settings',
  COD_NOT_CONFIGURED: 'Fill in the cash on delivery payee in the delivery settings',
  ADDRESS_INCOMPLETE: 'The order shipping address is incomplete for Nova Post',
} as const

/** Замовлення для admin і manager; іншим — `null` (відповідь 401/403 формує викликач). */
const loadOrder = async (req: PayloadRequest) => {
  const id = String(req.routeParams?.id ?? '')
  if (!id) return null
  return req.payload.findByID({
    collection: 'orders',
    id,
    depth: 0,
    disableErrors: true,
    overrideAccess: false,
    user: req.user,
    select: { orderNumber: true, shippingAddress: true, shipment: true, total: true, paidBani: true, quickSale: true },
    req,
  })
}

/** Перевірка доступу (явна, D7): декларації створюють і анулюють admin і manager. */
const guard = (req: PayloadRequest): Response | null => {
  if (!req.user) return fail(401, 'UNAUTHORIZED', 'Unauthorized')
  if (!checkRole(['admin', 'manager'], req.user)) return fail(403, 'FORBIDDEN', 'Forbidden')
  return null
}

const notFound = () => fail(404, 'ORDER_NOT_FOUND', 'Order not found')

/** Налаштування читає система: manager створює декларації, не маючи доступу до глобала. */
const loadSettings = (req: PayloadRequest) =>
  req.payload.findGlobal({ slug: 'delivery-settings', depth: 0, overrideAccess: true, req }) as Promise<
    DeliverySettingsData & { parcel?: Record<string, unknown> | null }
  >

/** Помилка Nova Post → відповідь: відмова з текстами від Nova Post (без ключа й токена) або 502. */
const novaPostFailure = (req: PayloadRequest, error: NovaPostError, action: string) => {
  if (error.kind === 'http' && (error.status === 400 || error.status === 404 || error.status === 409 || error.status === 422)) {
    return fail(422, 'NOVA_POST_REJECTED', 'Nova Post rejected the request', {
      errors: error.details ?? (error.code ? { errorMessage: error.code } : {}),
    })
  }
  req.payload.logger.error({ err: error, msg: `Nova Post ${action} request failed` })
  return fail(502, 'NOVA_POST_UNAVAILABLE', 'Nova Post is temporarily unavailable')
}

const positiveOr = (value: unknown, fallback: number) => (typeof value === 'number' && value > 0 ? value : fallback)

/**
 * `GET /api/orders/:id/shipment` (В28, N10): дані для вікна «Створити декларацію».
 * `defaults` — типові параметри (налаштування доставки, оцінка = сума замовлення, накладений платіж = неоплачена
 * частина, відділення відправки — типове); `senderDivisions` — відділення відправки з налаштувань для вибору
 * (`{ id, label, isDefault }`, типове позначене навіть без галочки); `problem` — чому створити не вийде (`QUICK_SALE`, `TTN_EXISTS`, `NOT_NOVAPOST`, `SENDER_NOT_CONFIGURED`,
 * `ADDRESS_INCOMPLETE`) з `fields`, або `null`. `codConfigured: false` — накладений платіж недоступний.
 */
export const shipmentPreview: Endpoint = {
  path: PATH,
  method: 'get',
  handler: async (req) => {
    const denied = guard(req)
    if (denied) return denied
    const order = await loadOrder(req)
    if (!order) return notFound()

    const settings = await loadSettings(req)
    const parcel = settings?.parcel ?? {}
    const totalBani = toBani(order.total ?? 0)
    const dueBani = Math.max(totalBani - (order.paidBani ?? 0), 0)
    const rows = (settings?.sender?.divisions ?? []).filter((row) => row.id)
    const defaultRow = defaultSenderDivision(rows)

    const defaults: ShipmentOptions = {
      payerType: 'Recipient',
      places: 1,
      weightKg: positiveOr(parcel.weightKg, 1),
      lengthCm: positiveOr(parcel.lengthCm, 30),
      widthCm: positiveOr(parcel.widthCm, 20),
      heightCm: positiveOr(parcel.heightCm, 10),
      declaredValue: totalBani > 0 ? fromBani(totalBani) : 1,
      codAmount: dueBani > 0 ? fromBani(dueBani) : null,
      description: (typeof parcel.description === 'string' && parcel.description.trim()) || 'Cosmetice',
      senderDivisionId: defaultRow?.id ?? null,
    }

    let problem: { code: string; fields?: string[] } | null = null
    if (order.quickSale) {
      problem = { code: 'QUICK_SALE' }
    } else if (order.shipment?.ttn) {
      problem = { code: 'TTN_EXISTS' }
    } else {
      // Перевірка відправника й адреси тим самим кодом, що й при створенні; без накладеного платежу.
      const built = buildShipmentRequest(order, settings, { ...defaults, codAmount: null })
      if (!built.ok) problem = { code: built.code, ...('fields' in built ? { fields: built.fields } : {}) }
    }
    const codCheck = buildShipmentRequest(order, settings, { ...defaults, codAmount: 1 })

    return Response.json({
      problem,
      codConfigured: codCheck.ok || codCheck.code !== 'COD_NOT_CONFIGURED',
      deliveryMethod: deliveryMethodOf(order.shippingAddress),
      defaults,
      senderDivisions: rows.map((row) => ({
        id: row.id,
        label: senderDivisionLabel(row),
        isDefault: row === defaultRow,
      })),
    })
  },
}

/**
 * `POST /api/orders/:id/shipment` (В28, N10): створити декларацію Nova Post з даних замовлення.
 * Тіло — параметри вікна: `payerType` (`Recipient` | `Sender`, Q12), `places`, `weightKg` (усього),
 * `lengthCm`/`widthCm`/`heightCm` (одного місця), `declaredValue`, `codAmount` (MDL або `null`), `description`,
 * `senderDivisionId` (рядок відділення відправки з налаштувань; без нього — типове).
 * 201 `{ shipment: { ttn, ttnRef, cost, scheduledDeliveryDate, codAmount } }`.
 * Помилки: 401; 403; 404 `ORDER_NOT_FOUND`; 400 `INVALID_PARAMS` з `fields`; 409 `QUICK_SALE`, `TTN_EXISTS`, `NOT_NOVAPOST`,
 * `SENDER_NOT_CONFIGURED`, `COD_NOT_CONFIGURED`, `ADDRESS_INCOMPLETE` (з `fields`); 422 `NOVA_POST_REJECTED`
 * з `errors` (поле → текст від Nova Post); 502 `NOVA_POST_UNAVAILABLE`.
 */
export const createShipmentEndpoint = ({ getClient = getNovaPostShipmentsClient }: Options = {}): Endpoint => ({
  path: PATH,
  method: 'post',
  handler: async (req) => {
    const denied = guard(req)
    if (denied) return denied

    await addDataAndFileToRequest(req)
    const parsed = parseShipmentOptions(req.data)
    if (!parsed.ok) return fail(400, 'INVALID_PARAMS', 'Invalid shipment parameters', { fields: parsed.fields })

    const order = await loadOrder(req)
    if (!order) return notFound()
    if (order.quickSale) return fail(409, 'QUICK_SALE', MESSAGES.QUICK_SALE)

    try {
      const outcome = await createOrderShipment({
        req,
        order,
        settings: await loadSettings(req),
        options: parsed.options,
        client: getClient(),
      })

      if (outcome.result === 'exists') return fail(409, 'TTN_EXISTS', 'The order already has a waybill number')
      if (outcome.result === 'created') return Response.json({ shipment: outcome.shipment }, { status: 201 })
      const { failure } = outcome
      return fail(409, failure.code, MESSAGES[failure.code], 'fields' in failure ? { fields: failure.fields } : {})
    } catch (error) {
      if (error instanceof NovaPostError) return novaPostFailure(req, error, 'create shipment')
      throw error
    }
  },
})

/**
 * `DELETE /api/orders/:id/shipment` (В28, N10): анулювати декларацію, створену через API.
 * Nova Post дозволяє це лише до прийняття відправлення. 200 `{ cancelled: true }`.
 * Помилки: 401; 403; 404 `ORDER_NOT_FOUND`; 409 `NO_TTN`; 409 `MANUAL_TTN` (номер введено вручну — анулювати
 * в кабінеті Nova Post); 422 `NOVA_POST_REJECTED`; 502 `NOVA_POST_UNAVAILABLE`.
 */
export const cancelShipmentEndpoint = ({ getClient = getNovaPostShipmentsClient }: Options = {}): Endpoint => ({
  path: PATH,
  method: 'delete',
  handler: async (req) => {
    const denied = guard(req)
    if (denied) return denied
    const order = await loadOrder(req)
    if (!order) return notFound()

    try {
      const outcome = await cancelOrderShipment({ req, order, client: getClient() })
      if (outcome.result === 'noTtn') return fail(409, 'NO_TTN', 'The order has no waybill number')
      if (outcome.result === 'manual') {
        return fail(409, 'MANUAL_TTN', 'The waybill was entered manually: cancel it in the Nova Post account')
      }
      return Response.json({ cancelled: true })
    } catch (error) {
      if (error instanceof NovaPostError) return novaPostFailure(req, error, 'delete shipment')
      throw error
    }
  },
})

const PRINT_DOCUMENTS: readonly NovaPostPrintDocument[] = ['marking', 'waybill']

/**
 * `GET /api/orders/:id/shipment/print?document=marking|waybill`: PDF маркування або накладної Nova Post
 * за збереженим номером ТТН (і створеним через API, і введеним вручну). Для admin і manager.
 * 200 `application/pdf` (inline). Помилки: 400 `INVALID_PARAMS`; 401; 403; 404 `ORDER_NOT_FOUND`; 409 `NO_TTN`;
 * 422 `NOVA_POST_REJECTED` з `errors`; 502 `NOVA_POST_UNAVAILABLE`.
 * Після друку маркування Nova Post не дає змінювати відправлення (лише видалити й створити нове).
 */
export const printShipmentEndpoint = ({ getClient = getNovaPostShipmentsClient }: Options = {}): Endpoint => ({
  path: `${PATH}/print`,
  method: 'get',
  handler: async (req) => {
    const denied = guard(req)
    if (denied) return denied

    const document = req.query?.document as NovaPostPrintDocument | undefined
    if (!document || !PRINT_DOCUMENTS.includes(document)) {
      return fail(400, 'INVALID_PARAMS', 'Unknown document', { fields: ['document'] })
    }
    const order = await loadOrder(req)
    if (!order) return notFound()
    const ttn = order.shipment?.ttn
    if (!ttn) return fail(409, 'NO_TTN', 'The order has no waybill number')

    try {
      const pdf = await getClient().printShipment(ttn, document)
      return new Response(pdf, {
        status: 200,
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `inline; filename="${ttn}-${document}.pdf"`,
          'Cache-Control': 'no-store',
        },
      })
    } catch (error) {
      if (error instanceof NovaPostError) return novaPostFailure(req, error, 'print shipment')
      throw error
    }
  },
})

export const createShipment = createShipmentEndpoint()
export const cancelShipment = cancelShipmentEndpoint()
export const printShipment = printShipmentEndpoint()
