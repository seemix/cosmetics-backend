import { APIError, type Endpoint, type PayloadRequest } from 'payload'

import { checkRole } from '@/access/utilities'
import { customT } from '@/i18n'
import { buildInvoiceHtml, type OrderInvoice } from '@/services/orders/orderInvoice.html'
import { relationID } from '@/services/orders/orderState'
import { toBani } from '@/utilities/money'

/**
 * `GET /api/orders/:id/invoice`: накладна збереженого замовлення як HTML-сторінка для друку.
 * Для admin і manager, роль перевіряється першою.
 */
export const getOrderInvoice: Endpoint = {
  path: '/:id/invoice',
  method: 'get',

  handler: async (req: PayloadRequest): Promise<Response> => {
    try {
      if (!checkRole(['admin', 'manager'], req.user)) return Response.json({ message: 'Forbidden' }, { status: 403 })

      const id = String(req.routeParams?.id ?? '')
      const order = await req.payload.findByID({ collection: 'orders', id, depth: 0, user: req.user, overrideAccess: false, req })

      const productIds = (order.items ?? []).map((item) => relationID(item.product)).filter((value) => value !== null)
      const { docs: products } = await req.payload.find({
        collection: 'products',
        where: { id: { in: productIds } },
        depth: 0,
        pagination: false,
        select: { title: true, article: true },
        // Чернетки й приховані товари теж мають потрапити в накладну.
        overrideAccess: true,
        req,
      })
      const productByID = new Map(products.map((product) => [String(product.id), product]))

      const customerID = relationID(order.customer)
      const customer = customerID
        ? await req.payload.findByID({ collection: 'users', id: customerID, depth: 0, overrideAccess: true, disableErrors: true, req })
        : null

      // Налаштування читає лише admin, а накладну друкує й manager.
      const { seller } = await req.payload.findGlobal({ slug: 'accounting-settings', depth: 0, overrideAccess: true, req })

      // Адреса доставки замовлення має пріоритет над даними профілю клієнта.
      const address = order.shippingAddress
      const customerName = [customer?.name, customer?.surname].filter(Boolean).join(' ')

      const invoice: OrderInvoice = {
        seller: {
          name: seller?.name || null,
          idno: seller?.idno || null,
          address: seller?.address || null,
          phone: seller?.phone || null,
        },
        number: order.orderNumber ?? String(order.id),
        date: order.createdAt,
        cancelled: order.status === 'cancelled',
        buyer: {
          name: address?.name || customerName || null,
          company: order.paymentType === 'transfer' ? order.SRL || null : null,
          phone: address?.phone || customer?.phone || null,
          address: [address?.city, address?.address].filter(Boolean).join(', ') || null,
        },
        comment: order.comment || null,
        items: (order.items ?? []).map((item) => {
          const productID = relationID(item.product)
          const product = productID ? productByID.get(String(productID)) : undefined
          const quantity = Number(item.quantity) || 0
          const priceBani = toBani(Number(item.price) || 0)

          return {
            title: product?.title ?? (productID ? String(productID) : '—'),
            article: product?.article ?? null,
            quantity,
            priceBani,
            amountBani: Math.round(priceBani * quantity),
          }
        }),
        discountBani: Math.max(toBani(Number(order.discount) || 0), 0),
        totalBani: toBani(Number(order.total) || 0),
        paidBani: Number(order.paidBani) || 0,
      }

      return new Response(buildInvoiceHtml(invoice, customT(req.t)), {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
      })
    } catch (error) {
      if (error instanceof APIError) {
        return Response.json({ message: error.message }, { status: error.status })
      }
      req.payload.logger.error({ err: error, msg: 'getOrderInvoice failed' })
      return Response.json({ message: 'Internal error' }, { status: 500 })
    }
  },
}
