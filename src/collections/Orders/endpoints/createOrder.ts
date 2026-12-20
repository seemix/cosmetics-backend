import { commitTransaction, initTransaction, killTransaction } from 'payload'
import type { Endpoint, PayloadRequest } from 'payload'
import { calculateProductPrice } from '@/services/price.service'
import { getPromoBrandIds, isBrandEligibleForPromo } from '@/services/promo.service'
import { checkPromoCode } from '@/collections/Carts/services/checkPromoCode'
import { flushAfterCommit, openAfterCommitQueue } from '@/services/notifications/afterCommit'

export const createOrder: Endpoint = {
  path: '/create',
  method: 'post',

  handler: async (req: PayloadRequest): Promise<Response> => {
    let shouldCommit = false

    try {
      const body = typeof req.json === 'function' ? await req.json() : req.json || req.body
      const { items, shippingAddress, comment, paymentType, SRL, promoCode } = body || {}

      if (!items?.length) {
        return Response.json({ error: 'Items are required' }, { status: 400 })
      }

      if (!shippingAddress) {
        return Response.json({ error: 'Shipping address is required' }, { status: 400 })
      }

      const user = req.user
      const isWholesale = user?.wholesale === true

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

      const orderItems = []
      const unavailableItems: Array<{ product: string; title: string; article: string }> = []
      let rawTotal = 0
      let totalDiscountAmount = 0

      const promoBrandIds = getPromoBrandIds(promoData?.brands)

      const discountPercent = promoData?.discountPercent ?? 0

      for (const item of items) {
        if (!item.product || !item.quantity) {
          return Response.json({ error: 'Invalid item format' }, { status: 400 })
        }

        const product = await req.payload.findByID({
          collection: 'products',
          id: item.product,
          depth: 1,
          req,
        })

        if (!product) {
          return Response.json({ message: `Product not found: ${item.product}` }, { status: 404 })
        }

        // Недоступний товар замовити не можна: збираємо всі такі позиції й відхиляємо замовлення після циклу.
        if (product.unavailable) {
          unavailableItems.push({ product: product.id, title: product.title, article: product.article })
          continue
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

      if (unavailableItems.length > 0) {
        return Response.json(
          { error: 'Some products are unavailable', code: 'PRODUCT_UNAVAILABLE', items: unavailableItems },
          { status: 409 },
        )
      }

      // 🎯 Округлюємо підсумкові суми
      const roundedTotal = Math.round(rawTotal)
      const roundedDiscount = Math.round(totalDiscountAmount)

      // 2. Створення замовлення в БД.
      // Замовлення, його хуки і читання результату йдуть в одній транзакції:
      // при помилці на будь-якому кроці в БД нічого не лишається.
      // Сповіщення з хуків чекають у черзі й надсилаються лише після коміту.
      const afterCommit = openAfterCommitQueue(req)
      shouldCommit = await initTransaction(req)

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
          shippingAddress,
          SRL,
          comment,
        },
        locale: (req.locale as 'ru' | 'ro') || 'ro',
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

      if (shouldCommit) await commitTransaction(req)
      await flushAfterCommit(req, afterCommit)

      return Response.json(
        {
          success: true,
          order: responseOrder,
        },
        { status: 201 },
      )
    } catch (error) {
      if (shouldCommit) await killTransaction(req)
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