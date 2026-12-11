import type { Endpoint, PayloadRequest } from 'payload'

import { checkRole } from '@/access/utilities'
import { normalizeShippingMethod } from '@/services/addresses/shippingSnapshot'

/** Знімок вважається порожнім, якщо в замовленні не заповнено жодного поля адреси. */
const hasValues = (snapshot: object | null | undefined): boolean =>
  Object.values(snapshot ?? {}).some(Boolean)

const respond = (addressId: string | null, address: object | null) =>
  Response.json({ addressId, address })

/**
 * Адреса за замовчуванням для предзаповнення checkout (В28, Q6, N6):
 * 1. останнє нескасоване замовлення клієнта, крім самовивозу: збережена адреса `sourceAddress`, якщо вона ще є
 *    й належить клієнту, інакше знімок `shippingAddress` без `addressId` (для способу `other` (Q21) —
 *    знімок з `deliveryMethod: 'other'` і контактами, без адреси);
 * 2. замовлень (або адреси в останньому) немає — збережена адреса, яку використано чи створено останньою;
 * 3. нічого немає — `{ addressId: null, address: null }`.
 * Умови за `customer` задані явно: без параметра admin і manager теж отримують лише свою адресу.
 * `?customer=<id>` (N9, форма замовлення в адмінці) — той самий розрахунок для вибраного клієнта:
 * лише admin і manager, і лише для користувача, якого вони бачать у `users`.
 */
export const getDefaultAddress: Endpoint = {
  method: 'get',
  path: '/default',

  handler: async (req: PayloadRequest): Promise<Response> => {
    const user = req.user
    if (!user) return Response.json({ message: 'Unauthorized' }, { status: 401 })

    const requested = req.searchParams?.get('customer')
    let customerId = user.id

    if (requested && requested !== String(user.id)) {
      if (!checkRole(['admin', 'manager'], user)) return Response.json({ message: 'Forbidden' }, { status: 403 })

      const { docs } = await req.payload.find({
        collection: 'users',
        where: { id: { equals: requested } },
        limit: 1,
        pagination: false,
        depth: 0,
        overrideAccess: false,
        user,
        req,
      })
      if (!docs[0]) return Response.json({ message: 'Not found' }, { status: 404 })
      customerId = docs[0].id
    }

    const { docs: orders } = await req.payload.find({
      collection: 'orders',
      // Самовивіз з магазину (лише адмінка, Q21) не є доставкою: такі замовлення пропускаються.
      where: {
        and: [
          { customer: { equals: customerId } },
          { status: { not_equals: 'cancelled' } },
          { 'shippingAddress.deliveryMethod': { not_equals: 'pickup' } },
        ],
      },
      sort: '-createdAt',
      limit: 1,
      pagination: false,
      depth: 0,
      select: { shippingAddress: true, sourceAddress: true },
      req,
    })
    const order = orders[0]

    if (order) {
      const source = order.sourceAddress
      const sourceId = typeof source === 'object' ? source?.id : source

      if (sourceId) {
        // `find`, а не `findByID`: видалена адреса лишає свій id у замовленні й це не помилка.
        const { docs } = await req.payload.find({
          collection: 'addresses',
          where: { and: [{ id: { equals: sourceId } }, { customer: { equals: customerId } }] },
          limit: 1,
          pagination: false,
          depth: 0,
          req,
        })
        if (docs[0]) return respond(docs[0].id, docs[0])
      }

      // Знімок до Q21 отримує `deliveryMethod` так само, як при збереженні замовлення.
      if (hasValues(order.shippingAddress)) return respond(null, normalizeShippingMethod({ ...order.shippingAddress }))
    }

    // «Найбільший lastUsedAt/createdAt»: для ще не використаної адреси датою є її створення.
    // Адрес не більше трьох (N2), тому порівнюються в пам'яті.
    const { docs: saved } = await req.payload.find({
      collection: 'addresses',
      where: { customer: { equals: customerId } },
      pagination: false,
      depth: 0,
      req,
    })
    const usedAt = (address: (typeof saved)[number]) => Date.parse(address.lastUsedAt ?? address.createdAt)
    const latest = [...saved].sort((a, b) => usedAt(b) - usedAt(a))[0]

    return latest ? respond(latest.id, latest) : respond(null, null)
  },
}
