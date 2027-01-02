import type { Endpoint, PayloadRequest } from 'payload'
import type { Address } from '@/payload-types'
import { canSeeDraftProducts } from '@/access/publishedProducts'
import { calculateProductPrice } from '@/services/price.service'
import { getPromoBrandIds, isBrandEligibleForPromo } from '@/services/promo.service'
import { checkPromoCode } from '@/collections/Carts/services/checkPromoCode'
import { flushAfterCommit, openAfterCommitQueue } from '@/services/notifications/afterCommit'
import { runInTransaction } from '@/services/documents/documentLifecycle'
import { customT } from '@/i18n'
import { findUnavailableProductIds, productUnavailableResponse } from '@/collections/Products/services/unavailableProducts'
import { InsufficientStockError } from '@/services/stock/errors'
import {
  addressCreateData,
  addressFromDoc,
  buildOtherShippingSnapshot,
  buildShippingSnapshot,
  parseShippingInput,
  shippingInputEmail,
  type NovaPostAddress,
  type ShippingSnapshot,
} from '@/services/addresses/shippingSnapshot'

/**
 * Залишок у відповіді 409 (В4, Q1): гостю кількість не показуємо, авторизованому лише наближену:
 * округлення донизу до кратного 5, але не менше 1, якщо товар ще є.
 */
const roundAvailable = (available: number): number =>
  available <= 0 ? 0 : Math.max(1, Math.floor(available / 5) * 5)

/** Збереження адреси (`saveAddress`) не вдалося; транзакцію Payload уже відкотив. */
class AddressNotSavedError extends Error {
  constructor(cause: unknown) {
    super('Address not saved', { cause })
  }
}

const addressErrorCode = (error: unknown) =>
  (error as { data?: { code?: string } } | undefined)?.data?.code ?? (error as Error | undefined)?.name

type ResolvedShipping = {
  snapshot: ShippingSnapshot
  /** Збережена адреса клієнта, з якої взято знімок (`addressId`). */
  sourceAddress?: string
  /** Нова адреса з запиту: її можна зберегти клієнту (`saveAddress`). */
  newAddress?: NovaPostAddress
  saveRequested: boolean
}

/**
 * Адреса доставки замовлення сайту (В28, N5):
 * - `addressId` — збережена адреса авторизованого клієнта; чужа або відсутня — 404 (гість теж);
 * - `shippingAddress` з `deliveryMethod: 'novapost'` (або лише з `deliveryType`) — нова адреса Nova Post,
 *   перевіряється як у колекції `addresses`;
 * - `shippingAddress` з `deliveryMethod: 'other'` — інший спосіб, узгоджується з менеджером (Q21):
 *   лише отримувач і телефон, адресу не зберігаємо;
 * - `shippingAddress` без `deliveryMethod` вважається Nova Post; старого формату (`name`/`city`/`address`)
 *   після F3 немає: такий запит — 400 `INVALID_SHIPPING_ADDRESS`.
 * Email: з `shippingAddress.email`, інакше з акаунта.
 */
const resolveShipping = async (
  req: PayloadRequest,
  { addressId, shippingAddress, saveAddress }: { addressId: unknown; shippingAddress: unknown; saveAddress: unknown },
): Promise<ResolvedShipping | Response> => {
  const saveRequested = saveAddress === true
  const user = req.user
  const accountEmail = typeof user?.email === 'string' ? user.email : ''
  const email = shippingInputEmail(shippingAddress) ?? accountEmail

  if (addressId) {
    const notFound = Response.json({ error: 'Address not found', code: 'ADDRESS_NOT_FOUND' }, { status: 404 })
    if (!user || (typeof addressId !== 'string' && typeof addressId !== 'number')) return notFound

    let doc: Address | undefined
    try {
      const { docs } = await req.payload.find({
        collection: 'addresses',
        where: { and: [{ id: { equals: addressId } }, { customer: { equals: user.id } }] },
        limit: 1,
        pagination: false,
        depth: 0,
        req,
      })
      doc = docs[0]
    } catch {
      // Некоректний ідентифікатор — те саме, що відсутня адреса.
    }
    if (!doc) return notFound

    const snapshot = buildShippingSnapshot(addressFromDoc(doc as unknown as Record<string, unknown>), email)
    return { snapshot, sourceAddress: doc.id, saveRequested }
  }

  const parsed = parseShippingInput(shippingAddress)
  // Email обов'язковий для замовлення сайту: гість вказує його в адресі, авторизованому береться з акаунта.
  const fields = [...(parsed.ok ? [] : parsed.fields), ...(email ? [] : ['email'])]
  if (!parsed.ok || fields.length > 0) {
    return Response.json({ error: 'Invalid shipping address', code: 'INVALID_SHIPPING_ADDRESS', fields }, { status: 400 })
  }

  // Інший спосіб: адреси немає, тож зберігати клієнту нічого (`addressSaved: false`, якщо просили).
  if (parsed.method === 'other') {
    return { snapshot: buildOtherShippingSnapshot(parsed.contact, email), saveRequested }
  }

  return {
    snapshot: buildShippingSnapshot(parsed.address, email),
    newAddress: parsed.address,
    saveRequested,
  }
}

export const createOrder: Endpoint = {
  path: '/create',
  method: 'post',

  handler: async (req: PayloadRequest): Promise<Response> => {
    try {
      const body = typeof req.json === 'function' ? await req.json() : req.json || req.body
      const { items, shippingAddress, addressId, saveAddress, comment, paymentType, SRL, promoCode } = body || {}

      if (!items?.length) {
        return Response.json({ error: 'Items are required' }, { status: 400 })
      }

      if (!shippingAddress && !addressId) {
        return Response.json({ error: 'Shipping address is required' }, { status: 400 })
      }

      const user = req.user
      const isWholesale = user?.wholesale === true

      // Адреса доставки (В28, N5): збережена адреса клієнта, нова адреса Nova Post або інший спосіб.
      const shipping = await resolveShipping(req, { addressId, shippingAddress, saveAddress })
      if (shipping instanceof Response) return shipping

      let promoData = null

      // 1. Валідація промокоду
      if (promoCode) {
        const promoResult = await checkPromoCode({
          req,
          promoCode,
          wholesale: isWholesale,
        })

        if (!promoResult.success) {
          return Response.json({ error: promoResult.error }, { status: 400 })
        }

        promoData = promoResult.promo
      }

      // Товари з ручною міткою `unavailable` не продаються: відповідь перелічує всі такі позиції.
      const unavailable = await findUnavailableProductIds(
        req,
        items.map((item: { product?: unknown }) => item?.product),
      )
      if (unavailable.size > 0) {
        return productUnavailableResponse(req, [...unavailable])
      }

      const orderItems: Array<{ product: string; quantity: number; price: number }> = []
      let rawTotal = 0
      let totalDiscountAmount = 0

      const promoBrandIds = getPromoBrandIds(promoData?.brands)

      const discountPercent = promoData?.discountPercent ?? 0

      for (const item of items) {
        // Кількість — ціле додатне: від'ємна чи дробова ламає суму (позиція «гасить» вартість іншої).
        if (!item.product || !Number.isInteger(Number(item.quantity)) || Number(item.quantity) <= 0) {
          return Response.json({ error: 'Invalid item format' }, { status: 400 })
        }

        const product = await req.payload.findByID({
          collection: 'products',
          id: item.product,
          depth: 1,
          req,
        })

        // Чернетку клієнт замовити не може: для нього її «немає».
        if (!product || (product._status === 'draft' && !canSeeDraftProducts(user))) {
          return Response.json({ message: `Product not found: ${item.product}` }, { status: 404 })
        }

        const { price, discountPrice } = calculateProductPrice({
          product,
          user,
        })

        const quantity = Number(item.quantity)
        const hasIndividualDiscount = discountPrice !== undefined && discountPrice !== null

        let finalUnitPrice = discountPrice ?? price
        let itemDiscount = 0

        const productBrandId = typeof product.brand === 'object' ? product.brand?.id : product.brand

        // Застосування промокоду (те саме правило брендів, що й у кошику)
        if (
          promoData &&
          !hasIndividualDiscount &&
          isBrandEligibleForPromo(promoBrandIds, productBrandId)
        ) {
          itemDiscount = (price * discountPercent) / 100
          finalUnitPrice = price - itemDiscount
          totalDiscountAmount += itemDiscount * quantity
        }

        // 🎯 Округлюємо ціну за одиницю товару до цілого числа
        finalUnitPrice = Math.round(finalUnitPrice)

        const lineTotal = finalUnitPrice * quantity
        rawTotal += lineTotal

        orderItems.push({
          product: product.id,
          quantity,
          price: finalUnitPrice,
        })
      }

      // 🎯 Округлюємо підсумкові суми
      const roundedTotal = Math.round(rawTotal)
      const roundedDiscount = Math.round(totalDiscountAmount)

      // 2. Створення замовлення в БД.
      // Замовлення, його хуки і читання результату йдуть в одній транзакції:
      // при помилці на будь-якому кроці в БД нічого не лишається.
      // Сповіщення з хуків чекають у черзі й надсилаються лише після коміту.
      // Конфлікт паралельних списань (WriteConflict тощо) повторює транзакцію до 3 разів,
      // з новою чергою сповіщень і новим номером замовлення.
      // `saveAddress`: адреса створюється в тій самій транзакції першою. Якщо її не вдалося зберегти
      // (ліміт адрес, N2), Payload уже відкотив транзакцію — замовлення створюється наново без збереження адреси.
      const placeOrder = (save: boolean) => runInTransaction(req, async () => {
        const afterCommit = openAfterCommitQueue(req)

        let sourceAddress = shipping.sourceAddress
        if (save && shipping.newAddress && user) {
          try {
            const saved = await req.payload.create({
              collection: 'addresses',
              data: addressCreateData(shipping.newAddress, user.id),
              depth: 0,
              req,
            })
            sourceAddress = saved.id
          } catch (error) {
            throw new AddressNotSavedError(error)
          }
        }

        const createdOrder = await req.payload.create({
          collection: 'orders',
          data: {
            customer: user?.id,
            items: orderItems,
            total: roundedTotal,
            discount: roundedDiscount > 0 ? roundedDiscount : undefined,
            promoCodeApplied: promoData ? promoData.code : undefined,
            paymentType,
            status: 'pending',
            shippingAddress: shipping.snapshot,
            sourceAddress,
            SRL,
            comment,
            clientLocale: req.locale === 'ru' ? 'ru' : 'ro',
          },
          locale: (req.locale as 'ru' | 'ro') || 'ro',
          context: { orderSource: 'web' },
          req,
        })

        const order = await req.payload.findByID({
          collection: 'orders',
          id: createdOrder.id,
          depth: 1,
          locale: req.locale,
          req,
        })

        const responseOrder = {
          id: order.id,
          orderNumber: order.orderNumber,
          items: order.items?.map((item) => {
            const product = typeof item.product === 'object' ? item.product : null

            return {
              title: product?.title,
              article: product?.article,
              subtitle: product?.subtitle,
              quantity: item.quantity,
              price: item.price,
            }
          }),
        }

        return { afterCommit, responseOrder }
      })

      let addressSaved = shipping.saveRequested && Boolean(shipping.newAddress && user)
      let result: Awaited<ReturnType<typeof placeOrder>>
      try {
        result = await placeOrder(addressSaved)
      } catch (error) {
        if (!(error instanceof AddressNotSavedError)) throw error
        // Код помилки без даних адреси: адреси й телефони в логи не потрапляють.
        req.payload.logger.warn({ msg: 'createOrder: address not saved', code: addressErrorCode(error.cause) })
        addressSaved = false
        result = await placeOrder(false)
      }
      const { afterCommit, responseOrder } = result

      await flushAfterCommit(req, afterCommit)

      return Response.json(
        {
          success: true,
          order: responseOrder,
          ...(shipping.saveRequested ? { addressSaved } : {}),
        },
        { status: 201 },
      )
    } catch (error) {
      // Нестача на складі: транзакцію вже відкочено, замовлення й сповіщень немає.
      if (error instanceof InsufficientStockError) {
        return Response.json(
          {
            success: false,
            code: 'INSUFFICIENT_STOCK',
            // Службове повідомлення містить склад і точний залишок: клієнту віддаємо загальне.
            message: customT(req.t)('custom:error:insufficientStockPublic'),
            items: error.items.map(({ product, requested, available }) => ({
              product,
              requested,
              ...(req.user ? { available: roundAvailable(available) } : {}),
            })),
          },
          { status: 409 },
        )
      }

      console.error('Create order error:', error)
      return Response.json(
        {
          success: false,
          message: 'Failed to create order',
        },
        { status: 500 },
      )
    }
  },
}