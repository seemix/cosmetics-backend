import type { DefaultServerCellComponentProps } from 'payload'

import { customT } from '@/i18n/labels'
import { toMoldovaPhone } from '@/services/novapost/shipments'

import './ordersList.css'

const idOf = (value: unknown): string | null =>
  value && typeof value === 'object' ? String((value as { id?: unknown }).id ?? '') || null : value ? String(value) : null

const fullName = (name: unknown, surname: unknown): string =>
  [name, surname].filter((part) => typeof part === 'string' && part.trim()).join(' ').trim()

/** Молдовський номер — місцевим записом через дефіси (069-123-456); інші лишаються, як введені. */
const dashedPhone = (raw: unknown): string => {
  const local = toMoldovaPhone(raw)?.match(/^\+373(\d{2})(\d{3})(\d{3})$/)
  if (local) return `0${local[1]}-${local[2]}-${local[3]}`
  return typeof raw === 'string' ? raw.trim() : ''
}

/**
 * Клітинка «Клієнт» у списку замовлень: ім'я та прізвище з адреси доставки
 * (форма заповнює її з клієнта), а якщо там порожньо — з картки клієнта.
 * Замовлення швидкої продажі (без клієнта) замість «—» мають мітку з блискавкою.
 * У списку замовлень під ім'ям по центру — телефон: з адреси доставки, інакше з картки клієнта.
 * Після імені — мова, якою клієнт оформив замовлення на сайті: «[ro]»; без неї (старі, з адмінки) лише ім'я.
 * Також у списку касових операцій: адреси там немає, тож ім'я завжди з картки, а телефон не показується.
 */
export const OrderCustomerNameCell = async ({ cellData, collectionSlug, i18n, payload, rowData }: DefaultServerCellComponentProps) => {
  if ((rowData as { quickSale?: unknown } | undefined)?.quickSale === true && !idOf(cellData)) {
    return <QuickSaleMark text={customT(i18n.t)('custom:quickSale:title')} />
  }

  const address = (rowData as { shippingAddress?: { name?: unknown; phone?: unknown } } | undefined)?.shippingAddress
  const shippingName = typeof address?.name === 'string' ? address.name.trim() : ''
  const withPhone = collectionSlug === 'orders'
  const shippingPhone = withPhone ? dashedPhone(address?.phone) : ''

  // Картка клієнта потрібна, лише коли чогось бракує в адресі.
  const customerID = idOf(cellData)
  const user =
    customerID && (!shippingName || (withPhone && !shippingPhone))
      ? await payload
          .findByID({ collection: 'users', id: customerID, depth: 0, select: { name: true, surname: true, email: true, phone: true } })
          .catch(() => null)
      : null

  const customerName =
    shippingName || (user && (fullName(user.name, (user as { surname?: unknown }).surname) || user.email)) || '—'
  const clientLocale = (rowData as { clientLocale?: unknown } | undefined)?.clientLocale
  const name = clientLocale ? `${customerName} [${clientLocale}]` : customerName
  const phone = shippingPhone || (withPhone ? dashedPhone((user as { phone?: unknown } | null)?.phone) : '')

  if (!phone) return <span>{name}</span>

  return (
    <span className="orders-list__customer">
      <span>{name}</span>
      <span className="orders-list__phone">{phone}</span>
    </span>
  )
}

/** Мітка «Швидка продажа»: блискавка (як у пункті меню) і підпис. */
const QuickSaleMark = ({ text }: { text: string }) => (
  <span className="orders-list__quick-sale">
    <svg aria-hidden="true" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z" />
    </svg>
    {text}
  </span>
)
