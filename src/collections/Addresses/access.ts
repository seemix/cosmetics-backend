import type { Access, Where } from 'payload'

import { isAdmin, isManager } from '@/access/isAdmin'

/** Власник: адреси, прив'язані до поточного користувача. */
const own = (id: string | number): Where => ({ customer: { equals: id } })

/**
 * Читання й зміна (В28, Q14): admin — усі; manager — свої та адреси клієнтів, яких він бачить у `users`
 * (роль `customer` без ролей `admin` і `manager`, як у `readUsers`); інші — лише свої.
 */
export const readOrUpdateAddresses: Access = ({ req: { user } }) => {
  if (!user) return false
  if (isAdmin(user)) return true
  if (!isManager(user)) return own(user.id)

  return {
    or: [
      own(user.id),
      { and: [{ 'customer.roles': { equals: 'customer' } }, { 'customer.roles': { not_in: ['admin', 'manager'] } }] },
    ],
  }
}

/**
 * Створення: будь-який авторизований. Власника адреси обмежує хук `assignAddressCustomer`
 * (клієнт — лише на себе, manager — лише на видимого йому клієнта); гість адрес не зберігає (Q7).
 */
export const createAddresses: Access = ({ req: { user } }) => Boolean(user?.id)

/** Видалення (Q14): admin або власник адреси; manager видаляє лише свої. */
export const deleteAddresses: Access = ({ req: { user } }) => {
  if (!user) return false
  if (isAdmin(user)) return true

  return own(user.id)
}
