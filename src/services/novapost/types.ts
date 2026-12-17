/**
 * Типи відповідей API Nova Post (міжнародний `api.novapost.com`, В28).
 * Описано лише поля, задокументовані в `docs/delivery/novapost-api-notes.md` і потрібні нам;
 * решту API може повертати, але код на них не покладається.
 */

/** Сторінка списку довідника (`/settlements`, `/divisions`). */
export type NovaPostPage<T> = {
  current_page: number
  last_page: number
  per_page: number
  total: number
  items: T[]
}

export type NovaPostSettlement = {
  /** Ідентифікатор населеного пункту; у нас зберігається як `settlement.ref` (рядком). */
  id: number
  name: string
  country?: { name?: string; code?: string }
  region?: { id?: number; name?: string; parent?: unknown } | null
  postCode1?: string | null
  postCode2?: string | null
  alternativeNames?: unknown
  externalId?: string | null
  prohibitedIssuance?: boolean
  prohibitedSending?: boolean
}

/** Категорія пункту Nova Post (`divisionCategory`). */
export type NovaPostDivisionCategory = 'PostBranch' | 'CargoBranch' | 'PUDO' | 'Postomat'

export type NovaPostDivision = {
  /** Ідентифікатор пункту; у нас — `division.ref`. `externalId` ключем не є (може змінити зміст). */
  id: number
  name: string
  shortName?: string | null
  number?: string | null
  address?: string | null
  settlement?: { id?: number; name?: string; region?: unknown }
  divisionCategory: NovaPostDivisionCategory
  status?: string
  prohibitedIssuance?: boolean
  prohibitedSending?: boolean
  externalId?: string | null
}

export type SearchSettlementsParams = {
  textSearch: string
  /** Великими літерами; без фільтра пошук глобальний. За замовчуванням `['MD']` (Q2). */
  countryCodes?: string[]
  limit?: number
  page?: number
}

export type ListDivisionsParams = {
  /** За замовчуванням `['MD']` (Q2). */
  countryCodes?: string[]
  settlementIds?: Array<number | string>
  divisionCategories?: NovaPostDivisionCategory[]
  /** Без параметра API повертає лише `Working`. */
  statuses?: string[]
  prohibitedIssuance?: boolean
  limit?: number
  page?: number
}

/** Запис історії відправлення (`GET /shipments/tracking/history`). */
export type NovaPostTrackingEvent = {
  code: number
  /** Назва статусу мовою `Accept-language` (у нас румунська, Q18). */
  code_name: string
  country_code?: string
  settlement?: string | null
  date: string
}

export type NovaPostTrackingHistory = {
  id?: number | string
  number: string
  history_tracking: NovaPostTrackingEvent[]
  related_numbers?: unknown
}

/** Послуга відправлення в `GET /shipments` (поля в snake_case, перевірено на проді 2026-12-17). */
export type NovaPostShipmentService = {
  service_code: string
  amount?: number | null
  /** Для `COD`: `Paid`, коли отримувач заплатив; для решти послуг — розрахунок за договором. */
  payment_status?: string | null
  currency_code?: string | null
}

/**
 * Відправлення з `GET /shipments?numbers[]=…` (повна картка, разом з ПІБ і телефонами учасників).
 * Описано лише поля для перевірки накладеного платежу.
 */
export type NovaPostShipmentDetails = {
  id: number | string
  number: string
  status?: string | null
  services?: NovaPostShipmentService[] | null
  tracking?: Array<{ code?: string | number | null }> | null
  onlineTracking?: { tracking_status_code?: string | number | null } | null
}

/** Хто платить за доставку (Q12: обирається вручну для кожної декларації). */
export type NovaPostPayerType = 'Sender' | 'Recipient'

/** Адреса для кур'єрської доставки (`addressParts`). */
export type NovaPostAddressParts = {
  city?: string
  street?: string
  building?: string
  flat?: string
  postCode?: string
}

/** Відправник або отримувач у `POST /shipments`: пункт Nova Post (`divisionId`) або адреса (`addressParts`). */
export type NovaPostShipmentParty = {
  /** Людина або контактна особа фірми. */
  name: string
  /**
   * Фірма-відправник: Nova Post шукає її за `companyTin` (IDNO) серед своїх клієнтів; невідомий код — 422
   * `company: not_found`, а `companyName` без коду ігнорується (sandbox, 2026-12-14).
   */
  companyName?: string
  companyTin?: string
  /** E.164, напр. `+37369123456`. */
  phone: string
  email?: string
  countryCode: 'MD'
  settlementId: number
  divisionId?: number
  addressParts?: NovaPostAddressParts
}

/** Місце відправлення: вага в грамах, габарити в міліметрах, оцінна вартість у MDL. */
export type NovaPostParcel = {
  rowNumber: number
  cargoCategory: 'parcel'
  parcelDescription: string
  insuranceCost: number
  actualWeight: number
  length: number
  width: number
  height: number
}

/**
 * Накладений платіж готівкою (`serviceCode: 'COD'`). Перевірено в sandbox 2026-12-11: для `cash` потрібні
 * дані того, хто отримує гроші (магазин): ім'я, прізвище, телефон цифрами без `+`, IDNP (`taxPayerId`) і email;
 * `amount` вказується двічі — у послузі й у `cash`.
 */
export type NovaPostCodService = {
  serviceCode: 'COD'
  shipmentParcelRowNumber: null
  amount: number
  contractNumber: null
  payerType: 'Recipient'
  additionalParameters: {
    cod: {
      cash: {
        amount: number
        currencyCode: 'MDL'
        commissionPayer: 'Recipient' | 'Sender'
        firstName: string
        lastName: string
        phone: string
        taxPayerId: string
        email: string
      }
      card: null
      bankAccount: null
    }
  }
}

/** Тіло `POST /shipments` для відправлення всередині Молдови (перевірено в sandbox 2026-12-11). */
export type NovaPostShipmentRequest = {
  payerType: NovaPostPayerType
  clientOrder?: string
  note?: string
  sender: NovaPostShipmentParty
  recipient: NovaPostShipmentParty
  parcels: NovaPostParcel[]
  services?: NovaPostCodService[]
}

/** Відповідь `POST /shipments` (201); описано лише поля, які ми читаємо. */
export type NovaPostCreatedShipment = {
  id: number | string
  /** Номер декларації, напр. `SHMD0016935770`. */
  number: string
  status?: string
  /** Вартість доставки в MDL разом з послугами (зокрема сумою накладеного платежу). */
  cost?: number
  scheduledDeliveryDate?: string | null
}
