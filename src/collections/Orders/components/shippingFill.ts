/**
 * Значення полів замовлення, які форма в адмінці підставляє в адресу доставки (В28, N9).
 * Чисті функції: їх використовує `ShippingFromCustomer`. Кожна повертає повний набір полів,
 * щоб від попередньої адреси нічого не лишалося.
 */

import type { DivisionOption, SettlementOption } from '@/endpoints/novapost'
import {
  addressFromDoc,
  buildShippingSnapshot,
  normalizeShippingMethod,
  placeLine,
} from '@/services/addresses/shippingSnapshot'

const SNAPSHOT_KEYS = [
  'name',
  'phone',
  'email',
  'city',
  'address',
  'deliveryMethod',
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

/** Шлях поля форми → значення. */
export type FormValues = Record<string, string | null>

const str = (value: unknown): string => (typeof value === 'string' ? value : '')

const inGroup = (values: Record<string, unknown>): FormValues =>
  Object.fromEntries(Object.entries(values).map(([key, value]) => [`shippingAddress.${key}`, str(value) || null]))

const userName = (user: Record<string, unknown>) => [str(user.name), str(user.surname)].filter(Boolean).join(' ')

/** Збережена адреса клієнта (документ `addresses`). Email адреса не має: він з акаунта. */
export const fromSavedAddress = (address: Record<string, unknown>, user: Record<string, unknown>): FormValues => ({
  ...inGroup(buildShippingSnapshot(addressFromDoc(address), str(user.email))),
  sourceAddress: str(address.id) || null,
})

/**
 * Знімок з останнього замовлення клієнта або, якщо його немає, дані акаунта (`users.city/street`, Q13).
 * Порожні контакти й порожнє місце доставки в знімку теж беруться з акаунта.
 */
export const fromSnapshot = (
  snapshot: Record<string, unknown> | null,
  user: Record<string, unknown>,
): FormValues => {
  // Знімок до Q21 отримує `deliveryMethod` з `deliveryType`, як і при збереженні замовлення.
  const source = normalizeShippingMethod(snapshot ?? {})
  const values: Record<string, unknown> = Object.fromEntries(SNAPSHOT_KEYS.map((key) => [key, source[key]]))

  values.name = str(source.name) || userName(user)
  values.phone = str(source.phone) || str(user.phone)
  values.email = str(source.email) || str(user.email)
  if (!str(source.city) && !str(source.address) && !str(source.deliveryMethod)) {
    values.city = str(user.city)
    values.address = str(user.street)
  }

  return { ...inGroup(values), sourceAddress: null }
}

const NO_DIVISION = {
  divisionRef: null,
  divisionNumber: null,
  divisionName: null,
  divisionCategory: null,
  divisionAddress: null,
}

/** Вибраний у пошуку населений пункт. Пункт видачі попереднього міста стирається. */
export const fromSettlement = (settlement: SettlementOption): FormValues => ({
  ...inGroup({
    country: 'MD',
    settlementRef: settlement.ref,
    settlementName: settlement.name,
    settlementRegion: settlement.region,
    city: settlement.name,
    address: null,
    ...NO_DIVISION,
  }),
  sourceAddress: null,
})

/** Очищений вибір населеного пункту: разом із ним стирається й пункт видачі. */
export const noSettlement = (): FormValues => ({
  ...inGroup({
    settlementRef: null,
    settlementName: null,
    settlementRegion: null,
    city: null,
    address: null,
    ...NO_DIVISION,
  }),
  sourceAddress: null,
})

/** Очищений вибір пункту видачі. */
export const noDivision = (): FormValues => ({
  ...inGroup({ ...NO_DIVISION, address: null }),
  sourceAddress: null,
})

/** Вибране в пошуку відділення або поштомат; `address` — той самий читабельний рядок, що й для сайту. */
export const fromDivision = (division: DivisionOption, deliveryType: 'warehouse' | 'postomat'): FormValues => ({
  ...inGroup({
    divisionRef: division.ref,
    divisionNumber: division.number,
    divisionName: division.name,
    divisionCategory: division.category,
    divisionAddress: division.address,
    address: placeLine({ deliveryType, division: { ...division, category: division.category as never } }),
  }),
  sourceAddress: null,
})
