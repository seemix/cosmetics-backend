import { Endpoint } from 'payload'
import { normalizeCartResponse } from '@/collections/Carts/services/normalizedCart'
import { getOrCreateCart } from '@/collections/Carts/services/getOrCreateCart'
import { cartPromoHelper } from '@/collections/Carts/services/cartPromoHelper'
import { getCartItemProductId, isCartOwnedBy } from '@/collections/Carts/utilities/cartItem'
import { customT } from '@/i18n'

export const addCartItem: Endpoint = {
  path: '/add-item',
  method: 'post',

  handler: async (req) => {
    const { user } = req

    // Автентифікація першою: до читання тіла (гість із порожнім тілом отримує 401, а не 500).
    if (!user) {
      return Response.json({ message: 'Unauthorized' }, { status: 401 })
    }

    const { item, promoCode } = await (req as any).json()
    const { productId, quantity } = item ?? {}

    if (!productId || typeof quantity !== 'number' || quantity <= 0) {
      return Response.json(
        { message: 'Invalid request body' },
        { status: 400 },
      )
    }

    // Недоступний товар (ручний прапорець `unavailable`) у кошик не додаємо.
    const product = await req.payload.findByID({
      collection: 'products',
      id: productId,
      depth: 0,
      select: { unavailable: true },
      disableErrors: true,
      req,
    })

    if (product?.unavailable) {
      return Response.json(
        { code: 'PRODUCT_UNAVAILABLE', message: customT(req.t)('custom:error:productUnavailable') },
        { status: 409 },
      )
    }

    // 1️⃣ Отримуємо кошик
    const cart = await getOrCreateCart(req, user.id)

    if (!isCartOwnedBy(cart, user.id)) {
      return Response.json(
        { message: 'Cart not found or forbidden' },
        { status: 403 },
      )
    }

    // 2️⃣ Шукаємо товар у кошику
    const existingItem = cart.items?.find(
      (item: any) => getCartItemProductId(item) === productId,
    )

    let updatedItems

    if (existingItem) {
      // 🟦 Збільшуємо кількість
      updatedItems = (cart.items ?? []).map((item: any) =>
        getCartItemProductId(item) === productId
          ? { ...item, quantity: item.quantity + quantity }
          : item,
      )
    } else {
      // 🟩 Додаємо новий item
      updatedItems = [
        ...(cart.items || []),
        {
          product: productId,
          quantity,
        },
      ]
    }

    // 3️⃣ Оновлюємо кошик (priceHook перераховує subtotal)
    const updatedCart = await req.payload.update({
      collection: 'carts',
      id: cart.id,
      data: {
        items: updatedItems,
      },
      req,
    })
    const normalized = await normalizeCartResponse(
      req,
      updatedCart,
      req.locale,
    )
    if (promoCode) {
      const cartWithPromoDiscount = await cartPromoHelper(req, req?.user?.id as string, normalized, promoCode)
      return Response.json({ success: true, cart: cartWithPromoDiscount })
    }
    return Response.json({
      success: true,
      cart: normalized,
    })
  },
}
