import {
  DELIVERY_TYPES,
  DIVISION_CATEGORIES,
  WEB_DELIVERY_METHODS,
  deliveryMethodOf,
  usesDivision,
  type DeliveryMethod,
  type DeliveryType,
  type DivisionCategory,
} from '@/collections/Addresses/deliveryTypes'

/**
 * Знімок адреси доставки в замовленні (В28, N5). Один сервіс для всіх джерел:
 * збереженої адреси клієнта (`addressId`), нової адреси з запиту й старого формату (до F3).
 * Крім полів Nova Post знімок заповнює `name`, `city` і `address` читабельним текстом:
 * Telegram, лист покупцю й накладна працюють з ними без змін.
 * Спосіб «інший, за узгодженням з менеджером» (Q21) зберігає лише отримувача й контакти.
 */

/** Адреса Nova Post у формі колекції `addresses`: так її надсилає фронтенд і так вона зберігається. */
export type NovaPostAddress = {
  label?: string
  firstName: string
  lastName: string
  phone: string
  country: 'MD'
  deliveryType: DeliveryType
  settlement: { ref: string; name: string; region?: string }
  division?: { ref: string; number?: string; name: string; address?: string; category: DivisionCategory }
  street?: string
  house?: string
  apartment?: string
  postalCode?: string
}

/** Отримувач без адреси: спосіб `other` (Q21), деталі доставки — у коментарі й у розмові з менеджером. */
export type RecipientContact = { firstName: string; lastName: string; phone: string }

/** Група `orders.shippingAddress` у новому форматі. Для `other` поля Nova Post порожні. */
export type ShippingSnapshot = {
  name: string
  phone: string
  email: string
  city: string | null
  address: string | null
  deliveryMethod: DeliveryMethod
  deliveryType: DeliveryType | null
  country: 'MD' | null
  settlementRef: string | null
  settlementName: string | null
  settlementRegion: string | null
  divisionRef: string | null
  divisionNumber: string | null
  divisionName: string | null
  divisionCategory: DivisionCategory | null
  divisionAddress: string | null
  street: string | null
  house: string | null
  apartment: string | null
  postalCode: string | null
}

/**
 * Старий формат `shippingAddress` (до переходу фронтенду, F3). Значення тут не перевіряються,
 * як і раніше: їх перевіряє валідація полів замовлення.
 */
export type LegacyShippingAddress = Record<'name' | 'phone' | 'email' | 'city' | 'address', string | null | undefined>

const LEGACY_KEYS = ['name', 'phone', 'email', 'city', 'address'] as const

const MAX_LENGTH = 200

/** Новий формат відрізняється від старого наявністю `deliveryMethod` або `deliveryType`. */
export const isNewShippingInput = (raw: unknown): boolean =>
  Boolean(raw) && typeof raw === 'object' && ('deliveryMethod' in (raw as object) || 'deliveryType' in (raw as object))

/** Старий формат передається як раніше, але лише його поля: поля Nova Post з ним не потрапляють у знімок. */
export const legacyShippingSnapshot = (raw: unknown): LegacyShippingAddress => {
  const source = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  return Object.fromEntries(LEGACY_KEYS.map((key) => [key, source[key]])) as LegacyShippingAddress
}

const clean = (value: unknown): string | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (typeof value !== 'string') return undefined
  const text = value.replace(/\s+/g, ' ').trim()
  return text && text.length <= MAX_LENGTH ? text : undefined
}

const objectOf = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

export type ParsedShippingInput =
  | { ok: true; method: 'novapost'; address: NovaPostAddress }
  | { ok: true; method: 'other'; contact: RecipientContact }
  | { ok: false; fields: string[] }

/** Email з `shippingAddress` запиту (будь-якого формату), якщо він вказаний. */
export const shippingInputEmail = (raw: unknown): string | undefined => clean(objectOf(raw).email)

/**
 * Перевіряє адресу нового формату з запиту `POST /orders/create`.
 * Спосіб (`deliveryMethod`, Q21): `novapost` (за замовчуванням, якщо передано лише `deliveryType`) або `other`.
 * Для Nova Post — ті самі правила, що й у колекції `addresses`: обов'язкові поля за `deliveryType`,
 * категорія пункту за Q17. Для `other` — лише отримувач і телефон.
 * Повертає шляхи невалідних полів, щоб фронтенд міг їх підсвітити.
 */
export const parseShippingInput = (raw: unknown): ParsedShippingInput => {
  const source = objectOf(raw)
  const invalid: string[] = []
  const need = (path: string, value: unknown) => {
    const text = clean(value)
    if (!text) invalid.push(path)
    return text ?? ''
  }

  const method = String(source.deliveryMethod ?? 'novapost')
  if (!(WEB_DELIVERY_METHODS as readonly string[]).includes(method)) {
    return { ok: false, fields: ['deliveryMethod'] }
  }

  if (method === 'other') {
    const contact = {
      firstName: need('firstName', source.firstName),
      lastName: need('lastName', source.lastName),
      phone: need('phone', source.phone),
    }
    return invalid.length > 0 ? { ok: false, fields: invalid } : { ok: true, method: 'other', contact }
  }

  const deliveryType = String(source.deliveryType ?? '')
  if (!(DELIVERY_TYPES as readonly string[]).includes(deliveryType)) invalid.push('deliveryType')
  if (source.country !== undefined && source.country !== null && source.country !== 'MD') invalid.push('country')

  const firstName = need('firstName', source.firstName)
  const lastName = need('lastName', source.lastName)
  const phone = need('phone', source.phone)

  const settlementSource = objectOf(source.settlement)
  const settlement = {
    ref: need('settlement.ref', settlementSource.ref),
    name: need('settlement.name', settlementSource.name),
    region: clean(settlementSource.region),
  }

  const address: NovaPostAddress = {
    label: clean(source.label),
    firstName,
    lastName,
    phone,
    country: 'MD',
    deliveryType: deliveryType as DeliveryType,
    settlement,
  }

  if (usesDivision(deliveryType)) {
    const divisionSource = objectOf(source.division)
    const category = clean(divisionSource.category) ?? ''
    const allowed: readonly string[] = DIVISION_CATEGORIES[deliveryType]
    if (!allowed.includes(category)) invalid.push('division.category')
    address.division = {
      ref: need('division.ref', divisionSource.ref),
      name: need('division.name', divisionSource.name),
      number: clean(divisionSource.number),
      address: clean(divisionSource.address),
      category: category as DivisionCategory,
    }
  } else if (deliveryType === 'courier') {
    address.street = need('street', source.street)
    address.house = need('house', source.house)
    address.apartment = clean(source.apartment)
    address.postalCode = clean(source.postalCode)
  }

  if (invalid.length > 0) return { ok: false, fields: invalid }
  return { ok: true, method: 'novapost', address }
}

/** Збережена адреса (документ `addresses`) у формі для знімка. */
export const addressFromDoc = (doc: Record<string, unknown>): NovaPostAddress => {
  const settlement = objectOf(doc.settlement)
  const division = objectOf(doc.division)
  const text = (value: unknown) => clean(value) ?? ''
  const optional = (value: unknown) => clean(value)

  return {
    label: optional(doc.label),
    firstName: text(doc.firstName),
    lastName: text(doc.lastName),
    phone: text(doc.phone),
    country: 'MD',
    deliveryType: doc.deliveryType as DeliveryType,
    settlement: { ref: text(settlement.ref), name: text(settlement.name), region: optional(settlement.region) },
    ...(usesDivision(doc.deliveryType)
      ? {
          division: {
            ref: text(division.ref),
            number: optional(division.number),
            name: text(division.name),
            address: optional(division.address),
            category: text(division.category) as DivisionCategory,
          },
        }
      : {}),
    street: optional(doc.street),
    house: optional(doc.house),
    apartment: optional(doc.apartment),
    postalCode: optional(doc.postalCode),
  }
}

/** Читабельний рядок місця доставки без населеного пункту: пункт Nova Post або вулиця й будинок. */
export const placeLine = (
  address: Pick<NovaPostAddress, 'deliveryType' | 'division' | 'street' | 'house' | 'apartment'>,
): string => {
  const division = usesDivision(address.deliveryType) ? address.division : undefined
  if (division) {
    return [division.name, division.number ? `№${division.number}` : '', division.address ?? '']
      .filter(Boolean)
      .join(', ')
  }
  const street = [address.street, address.house].filter(Boolean).join(' ')
  return [street, address.apartment ?? ''].filter(Boolean).join(', ')
}

/** Знімок для `orders.shippingAddress`. Email адреса не зберігає: його дає запит або акаунт. */
export const buildShippingSnapshot = (address: NovaPostAddress, email: string): ShippingSnapshot => {
  const division = usesDivision(address.deliveryType) ? address.division : undefined
  const courier = address.deliveryType === 'courier'

  return {
    name: [address.firstName, address.lastName].filter(Boolean).join(' '),
    phone: address.phone,
    email,
    city: address.settlement.name,
    address: placeLine(address),
    deliveryMethod: 'novapost',
    deliveryType: address.deliveryType,
    country: 'MD',
    settlementRef: address.settlement.ref,
    settlementName: address.settlement.name,
    settlementRegion: address.settlement.region ?? null,
    divisionRef: division?.ref ?? null,
    divisionNumber: division?.number ?? null,
    divisionName: division?.name ?? null,
    divisionCategory: division?.category ?? null,
    divisionAddress: division?.address ?? null,
    street: courier ? (address.street ?? null) : null,
    house: courier ? (address.house ?? null) : null,
    apartment: courier ? (address.apartment ?? null) : null,
    postalCode: courier ? (address.postalCode ?? null) : null,
  }
}

/** Поля знімка, що належать лише Nova Post: для іншого способу доставки вони порожні. */
const NOVA_POST_KEYS = [
  'deliveryType',
  'country',
  'settlementRef',
  'settlementName',
  'settlementRegion',
  'divisionRef',
  'divisionNumber',
  'divisionName',
  'divisionCategory',
  'divisionAddress',
  'street',
  'house',
  'apartment',
  'postalCode',
] as const

const NO_NOVA_POST = Object.fromEntries(NOVA_POST_KEYS.map((key) => [key, null])) as Record<
  (typeof NOVA_POST_KEYS)[number],
  null
>

/** Знімок для способу «інший, за узгодженням з менеджером» (Q21): адреси немає. */
export const buildOtherShippingSnapshot = (contact: RecipientContact, email: string): ShippingSnapshot => ({
  name: [contact.firstName, contact.lastName].filter(Boolean).join(' '),
  phone: contact.phone,
  email,
  city: null,
  address: null,
  deliveryMethod: 'other',
  ...NO_NOVA_POST,
})

/**
 * Узгоджує спосіб доставки зі знімком замовлення (хук групи `shippingAddress`):
 * знімок до Q21 отримує `deliveryMethod` з `deliveryType` (`pickup` переходить у спосіб),
 * а для самовивозу й іншого способу поля Nova Post стираються, щоб після зміни способу в адмінці
 * не лишалося прихованих даних. `city` і `address` лишаються: у них менеджер може записати домовленість.
 */
export const normalizeShippingMethod = <T extends Record<string, unknown>>(snapshot: T): T => {
  const method = deliveryMethodOf(snapshot)
  if (!method) return snapshot
  if (method === 'novapost') {
    // `pickup` більше не значення `deliveryType`: його місце — у `deliveryMethod`.
    return { ...snapshot, deliveryMethod: method, ...(snapshot.deliveryType === 'pickup' ? { deliveryType: null } : {}) }
  }
  return { ...snapshot, deliveryMethod: method, ...NO_NOVA_POST }
}

/** Дані для створення документа `addresses` з адреси запиту (`saveAddress`). */
export const addressCreateData = (address: NovaPostAddress, customer: string) => ({
  ...address,
  customer,
})
