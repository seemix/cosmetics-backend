import { ValidationError, type CollectionBeforeValidateHook } from 'payload'

import { isAdmin, isManager } from '@/access/isAdmin'
import { customT } from '@/i18n'

const idOf = (value: unknown) =>
  value && typeof value === 'object' ? (value as { id?: string | number }).id : (value as string | number | undefined)

const isEmpty = (id: string | number | undefined) => id === undefined || id === null || id === ''

/**
 * Власник адреси (В28, Q14). Замінює хук плагіна, який прив'язував адресу до автора за роллю `customer`:
 * manager із цією роллю створював би адресу клієнта на себе.
 * - Клієнт (не admin і не manager) завжди працює лише зі своїми адресами: `customer` = він сам.
 * - Manager вказує клієнта сам, але лише такого, якого бачить у `users` (перевірка від його імені).
 * - Admin — будь-якого користувача.
 * - Admin і manager без вказаного клієнта створюють адресу на себе (кабінет на сайті `customer` не передає).
 * Local API без користувача (системні виклики) не перевіряється.
 */
export const assignAddressCustomer: CollectionBeforeValidateHook = async ({ data, originalDoc, req, operation }) => {
  const user = req.user
  if (!data || !user) return data

  if (!isAdmin(user) && !isManager(user)) {
    data.customer = user.id
    return data
  }

  if (operation === 'create' && isEmpty(idOf(data.customer))) {
    data.customer = user.id
    return data
  }

  if (isAdmin(user)) return data

  const target = idOf(data.customer ?? originalDoc?.customer)
  // Незмінений власник на update не перевіряється: документ уже пройшов access `update`.
  if (operation === 'update' && String(target) === String(idOf(originalDoc?.customer))) return data
  if (target === undefined || target === null || target === '') return data

  const visible = await req.payload.count({
    collection: 'users',
    where: { id: { equals: target } },
    overrideAccess: false,
    user,
    req,
  })

  if (visible.totalDocs === 0) {
    throw new ValidationError({
      collection: 'addresses',
      errors: [{ path: 'customer', message: customT(req.t)('custom:error:addressCustomerInvalid') }],
    })
  }

  return data
}
