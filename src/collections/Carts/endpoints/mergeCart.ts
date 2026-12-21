import { Endpoint } from 'payload'

import { getOrCreateCart } from '@/collections/Carts/services/getOrCreateCart'
import { addOrUpdateCartItem } from '@/collections/Carts/services/addOrUpdateCartItem'
import { normalizeCartResponse } from '@/collections/Carts/services/normalizedCart'
import { findUnavailableProductIds } from '@/collections/Products/services/unavailableProducts'

type MergeCartBody = {
  items: {
    product: { id: string };
    quantity: number;
  }[];
};

export const mergeCart: Endpoint = {
  path: '/merge',
  method: 'post',
  handler: async (req) => {
    const { user } = req
    const body = await (req as any).json() as MergeCartBody

    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { items } = body

    if (!Array.isArray(items) || items.length === 0) {
      return Response.json({ cart: null })
    }

    let cart = await getOrCreateCart(req, user.id)

    // Позиції гостьового кошика з міткою `unavailable` не переносимо: злиття при вході не має падати.
    const unavailable = await findUnavailableProductIds(
      req,
      items.map((item) => item?.product?.id),
    )

    for (const item of items) {
      if (unavailable.has(String(item?.product?.id))) continue
      cart = addOrUpdateCartItem(cart, item)
    }

    const updatedCart = await req.payload.update({
      collection: 'carts',
      id: cart.id,
      data: cart,
      req,
    })
    const normalized = await normalizeCartResponse(
      req,
      updatedCart,
      req.locale,
    )

    return Response.json({
      success: true,
      cart: normalized,
    })
  },
}