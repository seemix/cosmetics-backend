import { ValidationError, type CollectionBeforeValidateHook, type Where } from 'payload'

import { customT } from '@/i18n'

import { ADDRESS_LIMIT_CODE, MAX_ADDRESSES_PER_CUSTOMER } from '../deliveryTypes'

const idOf = (value: unknown) =>
  value && typeof value === 'object' ? (value as { id?: string | number }).id : (value as string | number | undefined)

/**
 * Ліміт збережених адрес клієнта (В28, Q5): одне правило без винятків — для клієнта, manager, admin
 * і системних викликів Local API. Перевіряється на create і на update, якщо адреса переходить
 * до іншого клієнта. Видалення не обмежене. Має йти після `assignAddressCustomer` (той ставить `customer`).
 * Рахунок — у транзакції `req`; паралельні вставки можуть дати зайву адресу (ризик прийнято, розд. 6 плану).
 */
export const enforceAddressLimit: CollectionBeforeValidateHook = async ({ data, originalDoc, req, operation }) => {
  if (!data) return data

  const customer = idOf(data.customer ?? originalDoc?.customer)
  if (customer === undefined || customer === null || customer === '') return data
  if (operation === 'update' && String(customer) === String(idOf(originalDoc?.customer))) return data

  const where: Where = { customer: { equals: customer } }
  if (operation === 'update' && originalDoc?.id) where.id = { not_equals: originalDoc.id }

  const { totalDocs } = await req.payload.count({ collection: 'addresses', where, req })
  if (totalDocs < MAX_ADDRESSES_PER_CUSTOMER) return data

  const result = {
    collection: 'addresses',
    code: ADDRESS_LIMIT_CODE,
    errors: [
      {
        path: 'customer',
        message: customT(req.t)('custom:error:addressLimit', { max: String(MAX_ADDRESSES_PER_CUSTOMER) }),
      },
    ],
  }
  // `code` потрапляє в `errors[0].data.code` відповіді REST (formatErrors віддає `data` цілком).
  throw new ValidationError(result, req.t)
}
