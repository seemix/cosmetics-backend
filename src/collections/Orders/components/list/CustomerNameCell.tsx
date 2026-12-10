import type { DefaultServerCellComponentProps } from 'payload'

import { customT } from '@/i18n/labels'

import './ordersList.css'

const idOf = (value: unknown): string | null =>
  value && typeof value === 'object' ? String((value as { id?: unknown }).id ?? '') || null : value ? String(value) : null

const fullName = (name: unknown, surname: unknown): string =>
  [name, surname].filter((part) => typeof part === 'string' && part.trim()).join(' ').trim()

/**
 * Клітинка «Клієнт» у списку замовлень: ім'я та прізвище з адреси доставки
 * (форма заповнює її з клієнта), а якщо там порожньо — з картки клієнта.
 * Замовлення швидкої продажі (без клієнта) замість «—» мають мітку з блискавкою.
 * Також у списку касових операцій: адреси там немає, тож ім'я завжди з картки.
 */
export const OrderCustomerNameCell = async ({ cellData, i18n, payload, rowData }: DefaultServerCellComponentProps) => {
  if ((rowData as { quickSale?: unknown } | undefined)?.quickSale === true && !idOf(cellData)) {
    return <QuickSaleMark text={customT(i18n.t)('custom:quickSale:title')} />
  }

  const shippingName = (rowData as { shippingAddress?: { name?: unknown } } | undefined)?.shippingAddress?.name
  if (typeof shippingName === 'string' && shippingName.trim()) return <span>{shippingName.trim()}</span>

  const customerID = idOf(cellData)
  if (!customerID) return <span>—</span>

  const user = await payload
    .findByID({ collection: 'users', id: customerID, depth: 0, select: { name: true, surname: true, email: true } })
    .catch(() => null)
  if (!user) return <span>—</span>

  return <span>{fullName(user.name, (user as { surname?: unknown }).surname) || user.email || '—'}</span>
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
