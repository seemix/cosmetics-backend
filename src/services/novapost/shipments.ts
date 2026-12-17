import type { PayloadRequest } from 'payload'

import { deliveryMethodOf, usesDivision } from '@/collections/Addresses/deliveryTypes'
import type { Order } from '@/payload-types'

import type { NovaPostClient } from './client'
import { NovaPostError } from './errors'
import { SHIPMENT_STATUS_CONTEXT } from './tracking'
import type { NovaPostCodService, NovaPostPayerType, NovaPostShipmentParty, NovaPostShipmentRequest } from './types'

/**
 * Створення й анулювання декларації Nova Post з замовлення (В28, N10). Формат запиту перевірено в sandbox
 * 2026-12-11 (документація тіла `POST /shipments` не описує). Статус замовлення, оплата й облік не змінюються (Q10);
 * накладений платіж надсилається в Nova Post, а в замовленні сума лише довідкова (Q11).
 */

/**
 * Ключ `req.context` запису декларації, створеної через API: `applyShipment` не скидає `createdVia` і `ttnRef`.
 * Разом з ним ставиться `SHIPMENT_STATUS_CONTEXT`: змінюється лише `shipment`, сповіщення не потрібне.
 */
export const SHIPMENT_API_CONTEXT = 'shipmentApi'

/** IDNP — 13 цифр (отримувач накладеного платежу, вимога Nova Post `CODTaxPayerID`). */
export const IDNP_PATTERN = /^\d{13}$/

/** IDNO фірми-відправника — теж 13 цифр. */
export const IDNO_PATTERN = IDNP_PATTERN

/** Межі вікна «Створити декларацію». */
export const MAX_PLACES = 20
/** Скільки відділень відправки можна задати в налаштуваннях доставки. */
export const MAX_SENDER_DIVISIONS = 3
const MAX_WEIGHT_KG = 1000
const MAX_SIDE_CM = 1000
const MAX_AMOUNT_MDL = 1_000_000

/**
 * Телефон Молдови в E.164: `+37369123456`, `37369123456`, `069123456`, `69123456`, з пробілами чи дефісами.
 * Інший міжнародний номер з `+` (8–15 цифр) теж приймається. Невідомий формат — `null`.
 */
export const toMoldovaPhone = (raw: unknown): string | null => {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null
  const text = String(raw).trim()
  const digits = text.replace(/\D/g, '')
  if (/^373\d{8}$/.test(digits)) return `+${digits}`
  if (/^0\d{8}$/.test(digits)) return `+373${digits.slice(1)}`
  if (/^\d{8}$/.test(digits)) return `+373${digits}`
  if (text.startsWith('+') && /^\d{8,15}$/.test(digits)) return `+${digits}`
  return null
}

/** Параметри з вікна: платник (Q12 — щоразу вручну), місця, вага, габарити одного місця, оцінка, накладений платіж. */
export type ShipmentOptions = {
  payerType: NovaPostPayerType
  places: number
  weightKg: number
  lengthCm: number
  widthCm: number
  heightCm: number
  /** Оголошена (оцінна) вартість усього відправлення, MDL. */
  declaredValue: number
  /** Сума накладеного платежу, MDL; `null` — без нього. */
  codAmount: number | null
  description: string
  /** Відділення відправки — `id` рядка `sender.divisions`; `null` — типове з налаштувань. */
  senderDivisionId: string | null
}

export type ParsedShipmentOptions = { ok: true; options: ShipmentOptions } | { ok: false; fields: string[] }

const numberOf = (value: unknown): number | null => {
  const parsed = typeof value === 'string' ? Number(value.trim().replace(',', '.')) : value
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : null
}

/** Сума в MDL з двома знаками. */
const roundMdl = (value: number) => Math.round(value * 100) / 100

/** Перевіряє тіло `POST /orders/:id/shipment`; повертає шляхи невалідних полів. */
export const parseShipmentOptions = (raw: unknown): ParsedShipmentOptions => {
  const source = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const invalid: string[] = []
  const range = (name: string, min: number, max: number) => {
    const value = numberOf(source[name])
    if (value === null || value <= min || value > max) invalid.push(name)
    return value ?? 0
  }

  const payerType = source.payerType
  if (payerType !== 'Recipient' && payerType !== 'Sender') invalid.push('payerType')

  const places = numberOf(source.places)
  if (places === null || !Number.isInteger(places) || places < 1 || places > MAX_PLACES) invalid.push('places')

  const weightKg = range('weightKg', 0, MAX_WEIGHT_KG)
  const lengthCm = range('lengthCm', 0, MAX_SIDE_CM)
  const widthCm = range('widthCm', 0, MAX_SIDE_CM)
  const heightCm = range('heightCm', 0, MAX_SIDE_CM)
  const declaredValue = range('declaredValue', 0, MAX_AMOUNT_MDL)

  let codAmount: number | null = null
  if (source.codAmount !== undefined && source.codAmount !== null && source.codAmount !== '') {
    codAmount = range('codAmount', 0, MAX_AMOUNT_MDL)
  }

  const description = typeof source.description === 'string' ? source.description.replace(/\s+/g, ' ').trim() : ''
  if (!description || description.length > 255) invalid.push('description')

  const senderDivisionId = typeof source.senderDivisionId === 'string' ? source.senderDivisionId.trim() : ''

  if (invalid.length > 0) return { ok: false, fields: invalid }
  return {
    ok: true,
    options: {
      payerType: payerType as NovaPostPayerType,
      places: places as number,
      weightKg,
      lengthCm,
      widthCm,
      heightCm,
      declaredValue: roundMdl(declaredValue),
      codAmount: codAmount === null ? null : roundMdl(codAmount),
      description,
      senderDivisionId: senderDivisionId || null,
    },
  }
}

/** Рядок відділення відправки в налаштуваннях доставки. */
export type SenderDivisionRow = {
  id?: string | null
  settlement?: { ref?: string | null; name?: string | null } | null
  division?: { ref?: string | null; name?: string | null; number?: string | null } | null
  isDefault?: boolean | null
}

/** Типове відділення відправки: позначене, інакше перше. */
export const defaultSenderDivision = (rows: readonly SenderDivisionRow[] | null | undefined): SenderDivisionRow | null =>
  rows?.find((row) => row.isDefault) ?? rows?.[0] ?? null

/** Назва відділення відправки для вікна: назва й номер пункту, без них — назва міста. */
export const senderDivisionLabel = (row: SenderDivisionRow): string =>
  [row.division?.name, row.division?.number && `№${row.division.number}`].filter(Boolean).join(', ') ||
  row.settlement?.name ||
  ''

/** Глобал `delivery-settings` (лише потрібні поля). */
export type DeliverySettingsData = {
  sender?: {
    name?: string | null
    phone?: string | null
    companyTin?: string | null
    divisions?: readonly SenderDivisionRow[] | null
  } | null
  cod?: {
    firstName?: string | null
    lastName?: string | null
    phone?: string | null
    email?: string | null
    taxPayerId?: string | null
    commissionPayer?: 'Recipient' | 'Sender' | null
  } | null
}

export type BuildShipmentResult =
  | { ok: true; body: NovaPostShipmentRequest }
  /** Спосіб доставки замовлення не Nova Post. */
  | { ok: false; code: 'NOT_NOVAPOST' }
  /** Не заповнено відправника в налаштуваннях доставки. */
  | { ok: false; code: 'SENDER_NOT_CONFIGURED'; fields: string[] }
  /** Накладений платіж запитано, а отримувача грошей у налаштуваннях немає. */
  | { ok: false; code: 'COD_NOT_CONFIGURED'; fields: string[] }
  /** В адресі замовлення бракує даних для Nova Post. */
  | { ok: false; code: 'ADDRESS_INCOMPLETE'; fields: string[] }

const text = (value: unknown) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '')

/** Ідентифікатор з довідника Nova Post (у нас рядок) → ціле число для API. */
const idOf = (value: unknown): number | null => {
  const raw = text(value)
  return /^\d{1,15}$/.test(raw) ? Number(raw) : null
}

type OrderForShipment = Pick<Order, 'orderNumber' | 'shippingAddress'>

/**
 * Тіло `POST /shipments` з замовлення, налаштувань і параметрів вікна; без мережі.
 * Отримувач — зі знімка `shippingAddress` (пункт Nova Post за `divisionRef` або адреса кур'єра),
 * відправник — з налаштувань (відправка з вибраного або типового відділення). Місця однакові: вага й оцінка діляться порівну.
 */
export const buildShipmentRequest = (
  order: OrderForShipment,
  settings: DeliverySettingsData | null | undefined,
  options: ShipmentOptions,
): BuildShipmentResult => {
  const address = order.shippingAddress
  if (deliveryMethodOf(address) !== 'novapost') return { ok: false, code: 'NOT_NOVAPOST' }

  // Відправник.
  const senderMissing: string[] = []
  const senderName = text(settings?.sender?.name)
  if (!senderName) senderMissing.push('sender.name')
  const senderPhone = toMoldovaPhone(settings?.sender?.phone)
  if (!senderPhone) senderMissing.push('sender.phone')
  // Відділення: вибране у вікні або типове; невідомий `id` (рядок видалили з налаштувань) — помилка.
  const rows = settings?.sender?.divisions ?? []
  const row = options.senderDivisionId
    ? rows.find((item) => item.id === options.senderDivisionId)
    : defaultSenderDivision(rows)
  const senderSettlement = idOf(row?.settlement?.ref)
  const senderDivision = idOf(row?.division?.ref)
  if (!row) senderMissing.push(options.senderDivisionId ? 'senderDivisionId' : 'sender.divisions')
  else if (senderSettlement === null || senderDivision === null) senderMissing.push('sender.divisions')
  const companyTin = text(settings?.sender?.companyTin)
  if (companyTin && !IDNO_PATTERN.test(companyTin)) senderMissing.push('sender.companyTin')
  if (senderMissing.length > 0) return { ok: false, code: 'SENDER_NOT_CONFIGURED', fields: senderMissing }

  // Отримувач.
  const addressMissing: string[] = []
  const name = text(address?.name)
  if (!name) addressMissing.push('name')
  const phone = toMoldovaPhone(address?.phone)
  if (!phone) addressMissing.push('phone')
  const settlementId = idOf(address?.settlementRef)
  if (settlementId === null) addressMissing.push('settlementRef')

  const recipient: NovaPostShipmentParty = { name, phone: phone ?? '', countryCode: 'MD', settlementId: settlementId ?? 0 }
  const email = text(address?.email)
  if (email) recipient.email = email

  const deliveryType = address?.deliveryType
  if (usesDivision(deliveryType)) {
    const divisionId = idOf(address?.divisionRef)
    if (divisionId === null) addressMissing.push('divisionRef')
    else recipient.divisionId = divisionId
  } else if (deliveryType === 'courier') {
    const street = text(address?.street)
    const building = text(address?.house)
    if (!street) addressMissing.push('street')
    if (!building) addressMissing.push('house')
    recipient.addressParts = {
      city: text(address?.settlementName) || text(address?.city),
      street,
      building,
      ...(text(address?.apartment) ? { flat: text(address?.apartment) } : {}),
      ...(text(address?.postalCode) ? { postCode: text(address?.postalCode) } : {}),
    }
  } else {
    addressMissing.push('deliveryType')
  }
  if (addressMissing.length > 0) return { ok: false, code: 'ADDRESS_INCOMPLETE', fields: addressMissing }

  // Накладений платіж: гроші отримує магазин (налаштування `cod`).
  let services: NovaPostCodService[] | undefined
  if (options.codAmount !== null) {
    const cod = settings?.cod
    const codMissing: string[] = []
    const firstName = text(cod?.firstName)
    const lastName = text(cod?.lastName)
    const codPhone = toMoldovaPhone(cod?.phone)
    const codEmail = text(cod?.email)
    const taxPayerId = text(cod?.taxPayerId)
    if (!firstName) codMissing.push('cod.firstName')
    if (!lastName) codMissing.push('cod.lastName')
    if (!codPhone) codMissing.push('cod.phone')
    if (!codEmail) codMissing.push('cod.email')
    if (!IDNP_PATTERN.test(taxPayerId)) codMissing.push('cod.taxPayerId')
    if (codMissing.length > 0) return { ok: false, code: 'COD_NOT_CONFIGURED', fields: codMissing }

    services = [
      {
        serviceCode: 'COD',
        shipmentParcelRowNumber: null,
        amount: options.codAmount,
        contractNumber: null,
        payerType: 'Recipient',
        additionalParameters: {
          cod: {
            cash: {
              amount: options.codAmount,
              currencyCode: 'MDL',
              commissionPayer: cod?.commissionPayer === 'Sender' ? 'Sender' : 'Recipient',
              firstName,
              lastName,
              // У `cod.cash` API приймає телефон лише цифрами, без `+`.
              phone: (codPhone as string).slice(1),
              taxPayerId,
              email: codEmail,
            },
            card: null,
            bankAccount: null,
          },
        },
      },
    ]
  }

  // Вага — у грамах кратно 10, габарити — у міліметрах; оцінка ділиться порівну, остача — на перше місце.
  const placeWeight = Math.max(10, Math.round((options.weightKg * 1000) / options.places / 10) * 10)
  const placeInsurance = Math.floor((options.declaredValue / options.places) * 100) / 100
  const firstInsurance = roundMdl(options.declaredValue - placeInsurance * (options.places - 1))
  const parcels = Array.from({ length: options.places }, (_, index) => ({
    rowNumber: index + 1,
    cargoCategory: 'parcel' as const,
    parcelDescription: options.description,
    insuranceCost: index === 0 ? firstInsurance : placeInsurance,
    actualWeight: placeWeight,
    length: Math.max(1, Math.round(options.lengthCm * 10)),
    width: Math.max(1, Math.round(options.widthCm * 10)),
    height: Math.max(1, Math.round(options.heightCm * 10)),
  }))

  return {
    ok: true,
    body: {
      payerType: options.payerType,
      ...(order.orderNumber ? { clientOrder: String(order.orderNumber).slice(0, 50) } : {}),
      sender: {
        name: senderName,
        phone: senderPhone as string,
        countryCode: 'MD',
        settlementId: senderSettlement as number,
        divisionId: senderDivision as number,
        // Фірму Nova Post знаходить за IDNO серед своїх клієнтів; без коду відправник — «Private person».
        ...(companyTin ? { companyName: senderName, companyTin } : {}),
      },
      recipient,
      parcels,
      ...(services ? { services } : {}),
    },
  }
}

export type CreatedShipment = {
  ttn: string
  ttnRef: string
  /** Вартість доставки з послугами за даними Nova Post, MDL; у замовленні не зберігається (Q12). */
  cost: number | null
  scheduledDeliveryDate: string | null
  codAmount: number | null
}

export type CreateShipmentResult =
  | { result: 'created'; shipment: CreatedShipment }
  /** У замовленні вже є номер декларації. */
  | { result: 'exists' }
  /** Даних замовлення чи налаштувань не вистачає; API не викликався. */
  | { result: 'invalid'; failure: ShipmentBuildFailure }

export type ShipmentBuildFailure = Extract<BuildShipmentResult, { ok: false }>

type CreateOptions = {
  req: PayloadRequest
  order: Pick<Order, 'id' | 'orderNumber' | 'shippingAddress' | 'shipment'>
  settings: DeliverySettingsData | null | undefined
  options: ShipmentOptions
  client: NovaPostClient
}

/**
 * Створює відправлення в Nova Post і зберігає в замовленні `ttn`, `ttnRef`, `createdVia: 'api'` і довідковий
 * `codAmount`. Якщо замовлення не вдалося зберегти, створене відправлення видаляється з API (щоб не лишилось
 * декларації без замовлення). Помилки API (`NovaPostError`) кидаються далі.
 */
export async function createOrderShipment({ req, order, settings, options, client }: CreateOptions): Promise<CreateShipmentResult> {
  if (order.shipment?.ttn) return { result: 'exists' }

  const built = buildShipmentRequest(order, settings, options)
  if (!built.ok) return { result: 'invalid', failure: built }

  const created = await client.createShipment(built.body)
  const shipment: CreatedShipment = {
    ttn: created.number,
    ttnRef: String(created.id),
    cost: typeof created.cost === 'number' ? created.cost : null,
    scheduledDeliveryDate: created.scheduledDeliveryDate ?? null,
    codAmount: options.codAmount,
  }

  try {
    await req.payload.update({
      collection: 'orders',
      id: order.id,
      data: {
        shipment: {
          ttn: shipment.ttn,
          ttnRef: shipment.ttnRef,
          carrier: 'novapost',
          createdVia: 'api',
          codAmount: shipment.codAmount,
          codStatus: null,
          codCheckedAt: null,
          statusCode: null,
          statusText: null,
          statusUpdatedAt: null,
        },
      },
      depth: 0,
      context: { [SHIPMENT_API_CONTEXT]: true, [SHIPMENT_STATUS_CONTEXT]: true },
      req,
    })
  } catch (error) {
    await client.deleteShipment(created.id).catch((deleteError: unknown) => {
      req.payload.logger.error({ err: deleteError, msg: `Nova Post shipment ${shipment.ttn} is left without an order` })
    })
    throw error
  }

  return { result: 'created', shipment }
}

export type CancelShipmentResult =
  | { result: 'cancelled' }
  /** Номера немає. */
  | { result: 'noTtn' }
  /** Номер введено вручну: анулювати його можна лише в кабінеті Nova Post. */
  | { result: 'manual' }

/** Nova Post уже не має відправлення: видалене раніше (кабінет, повтор) або не знайдене. */
const isAlreadyGone = (error: unknown) =>
  error instanceof NovaPostError &&
  error.kind === 'http' &&
  (error.status === 404 || error.code === 'shipment_was_deleted' || error.code === 'shipment_not_found')

/**
 * Анулює декларацію, створену через API: `DELETE /shipments/{ttnRef}` і очищення групи `shipment`.
 * Nova Post дозволяє це лише до прийняття відправлення; інакше `NovaPostError` (422) кидається далі.
 * Уже видалене в Nova Post відправлення просто прибирається із замовлення.
 */
export async function cancelOrderShipment({
  req,
  order,
  client,
}: {
  req: PayloadRequest
  order: Pick<Order, 'id' | 'shipment'>
  client: NovaPostClient
}): Promise<CancelShipmentResult> {
  const shipment = order.shipment
  if (!shipment?.ttn) return { result: 'noTtn' }
  if (shipment.createdVia !== 'api' || !shipment.ttnRef) return { result: 'manual' }

  try {
    await client.deleteShipment(shipment.ttnRef)
  } catch (error) {
    if (!isAlreadyGone(error)) throw error
  }

  await req.payload.update({
    collection: 'orders',
    id: order.id,
    data: {
      shipment: {
        ttn: null,
        ttnRef: null,
        carrier: null,
        createdVia: null,
        codAmount: null,
        codStatus: null,
        codCheckedAt: null,
        statusCode: null,
        statusText: null,
        statusUpdatedAt: null,
      },
    },
    depth: 0,
    context: { [SHIPMENT_API_CONTEXT]: true, [SHIPMENT_STATUS_CONTEXT]: true },
    req,
  })

  return { result: 'cancelled' }
}
