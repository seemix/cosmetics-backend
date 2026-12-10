import { addDataAndFileToRequest, APIError, type Endpoint, type PayloadRequest, type Where } from 'payload'

import { checkRole } from '@/access/utilities'
import { saveAndShipOrder } from '@/collections/Orders/endpoints/shipOrder'
import { ORDER_PRICE_TYPE_CONTEXT_KEY } from '@/collections/Orders/hooks/populatePricesAndTotal'
import { customT, type CustomTranslationsKeys } from '@/i18n'
import { isPriceType, productPriceByType, type PriceType } from '@/services/price.service'
import { relationID } from '@/services/orders/orderState'
import { errorResponse } from '@/utilities/errorResponse'

/** Налаштування сторінки «Швидка продажа». */
export type QuickSaleConfig = {
  warehouse: { id: string; name: string } | null
  priceType: PriceType
  accounts: Array<{ id: string; name: string; kind: 'cash' | 'bank' }>
}

/** Товар у пошуку: ціна (MDL) за обраним типом цін і доступний залишок на складі продажу. */
export type QuickSaleProduct = { id: string; title: string; article: string; price: number; available: number }

/** Тіло `POST /api/orders/quick-sale`. */
export type QuickSaleBody = {
  items: Array<{ product: string; quantity: number }>
  account: string
  priceType?: PriceType
}

const OBJECT_ID = /^[0-9a-f]{24}$/i
const SEARCH_LIMIT = 20
const MAX_IDS = 100

const fail = (req: PayloadRequest, key: CustomTranslationsKeys, status: number, variables?: Record<string, string>): never => {
  throw new APIError(customT(req.t)(key, variables), status, undefined, true)
}

const invalid = (req: PayloadRequest, fields: string[]): never => fail(req, 'custom:error:quickSaleInvalid', 400, { fields: fields.join(', ') })

const forbidden = () => Response.json({ message: 'Forbidden' }, { status: 403 })

/** Склад і тип цін з налаштувань обліку. Налаштування читає лише admin, тож роль перевіряє викликач (D7). */
const quickSaleSettings = async (req: PayloadRequest) => {
  const settings = await req.payload.findGlobal({ slug: 'accounting-settings', depth: 0, req })
  const priceType: PriceType = isPriceType(settings.quickSale?.priceType) ? settings.quickSale.priceType : 'retail'
  return { warehouse: relationID(settings.quickSale?.warehouse), priceType }
}

/** Склад продажу або 409, якщо його не задано чи він неактивний. */
const requireWarehouse = async (req: PayloadRequest, warehouse: string | null) => {
  const doc = warehouse
    ? await req.payload.findByID({ collection: 'warehouses', id: warehouse, depth: 0, disableErrors: true, req })
    : null
  if (!doc || doc.isActive === false) fail(req, 'custom:error:quickSaleNoWarehouse', 409)
  return doc!
}

/**
 * `GET /api/orders/quick-sale`: склад і тип цін з налаштувань та активні каси для сторінки
 * «Швидка продажа». Admin і manager; каси читаються від імені користувача (manager бачить їх без залишку, В19).
 */
export const quickSaleConfig: Endpoint = {
  path: '/quick-sale',
  method: 'get',
  handler: async (req: PayloadRequest): Promise<Response> => {
    try {
      if (!checkRole(['admin', 'manager'], req.user)) return forbidden()

      const settings = await quickSaleSettings(req)
      const warehouse = settings.warehouse
        ? await req.payload.findByID({ collection: 'warehouses', id: settings.warehouse, depth: 0, disableErrors: true, req })
        : null
      const accounts = await req.payload.find({
        collection: 'cash-accounts',
        where: { isActive: { equals: true } },
        sort: 'name',
        pagination: false,
        depth: 0,
        user: req.user,
        overrideAccess: false,
        req,
      })

      const body: QuickSaleConfig = {
        warehouse: warehouse && warehouse.isActive !== false ? { id: String(warehouse.id), name: warehouse.name } : null,
        priceType: settings.priceType,
        accounts: accounts.docs.map((account) => ({ id: String(account.id), name: account.name, kind: account.kind })),
      }
      return Response.json(body)
    } catch (error) {
      return errorResponse(req, error, 'quickSaleConfig')
    }
  },
}

/**
 * `GET /api/orders/quick-sale/products?q=<текст>&priceType=<retail|wholesale>` або `?ids=<id,id>`:
 * товари за назвою чи артикулом (до 20) або за id (щоб перерахувати кошик при зміні типу цін).
 * Ціна за типом цін, як її поставить замовлення, і доступний залишок (qty − резерв) на складі продажу.
 * Ціни читаються повз field access: manager бачить ціну, за якою сам продає.
 */
export const quickSaleProducts: Endpoint = {
  path: '/quick-sale/products',
  method: 'get',
  handler: async (req: PayloadRequest): Promise<Response> => {
    try {
      if (!checkRole(['admin', 'manager'], req.user)) return forbidden()

      const query = req.query ?? {}
      const q = typeof query.q === 'string' ? query.q.trim() : ''
      const ids = typeof query.ids === 'string' && query.ids ? query.ids.split(',') : []
      const rawPriceType = query.priceType
      const errors: string[] = []
      if (query.q !== undefined && typeof query.q !== 'string') errors.push('q')
      if (query.ids !== undefined && typeof query.ids !== 'string') errors.push('ids')
      if (ids.length > MAX_IDS || ids.some((id) => !OBJECT_ID.test(id))) errors.push('ids')
      if (rawPriceType !== undefined && !isPriceType(rawPriceType)) errors.push('priceType')
      if (errors.length > 0) invalid(req, errors)

      const settings = await quickSaleSettings(req)
      const priceType = isPriceType(rawPriceType) ? rawPriceType : settings.priceType
      if (!q && ids.length === 0) return Response.json({ docs: [] })

      const where: Where = ids.length
        ? { id: { in: ids } }
        : { or: [{ title: { like: q } }, { article: { like: q } }] }
      const products = await req.payload.find({
        collection: 'products',
        where,
        sort: 'title',
        limit: ids.length ? ids.length : SEARCH_LIMIT,
        depth: 0,
        select: { title: true, article: true, retailPrice: true, wholesalePrice: true },
        req,
      })

      const productIds = products.docs.map((product) => String(product.id))
      const balances =
        settings.warehouse && productIds.length
          ? await req.payload.find({
              collection: 'stock-balances',
              where: { and: [{ warehouse: { equals: settings.warehouse } }, { product: { in: productIds } }] },
              pagination: false,
              depth: 0,
              select: { product: true, qty: true, reserved: true },
              req,
            })
          : { docs: [] }
      const available = new Map<string, number>()
      for (const balance of balances.docs) {
        const product = String(relationID(balance.product))
        available.set(product, (available.get(product) ?? 0) + Math.max(0, balance.qty - (balance.reserved ?? 0)))
      }

      const docs: QuickSaleProduct[] = products.docs.map((product) => ({
        id: String(product.id),
        title: product.title,
        article: product.article,
        price: productPriceByType(product, priceType),
        available: available.get(String(product.id)) ?? 0,
      }))
      return Response.json({ docs, priceType })
    } catch (error) {
      return errorResponse(req, error, 'quickSaleProducts')
    }
  },
}

/** Тіло запиту; неправильні значення дають 400 з переліком полів. */
const parseBody = (req: PayloadRequest, value: unknown): QuickSaleBody => {
  const { items, account, priceType } = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
  const errors: string[] = []

  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_IDS) errors.push('items')
  else
    items.forEach((item, index) => {
      const { product, quantity } = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
      if (typeof product !== 'string' || !OBJECT_ID.test(product)) errors.push(`items.${index}.product`)
      if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity <= 0) errors.push(`items.${index}.quantity`)
    })
  if (typeof account !== 'string' || !OBJECT_ID.test(account)) errors.push('account')
  if (priceType !== undefined && !isPriceType(priceType)) errors.push('priceType')
  if (errors.length > 0) invalid(req, errors)

  return {
    items: (items as QuickSaleBody['items']).map(({ product, quantity }) => ({ product, quantity })),
    account: account as string,
    priceType: priceType as PriceType | undefined,
  }
}

/**
 * `POST /api/orders/quick-sale` (`QuickSaleBody`): продаж без клієнта за один запит. Замовлення
 * з адмінки на склад з налаштувань, ціни за обраним типом (за замовчуванням з налаштувань),
 * повна оплата в обрану касу й відвантаження: той самий шлях, що «Зберегти і провести»
 * (`saveAndShipOrder`, від імені користувача, в одній транзакції). Відповідь `{ doc, message }`.
 */
export const quickSale: Endpoint = {
  path: '/quick-sale',
  method: 'post',
  handler: async (req: PayloadRequest): Promise<Response> => {
    try {
      if (!checkRole(['admin', 'manager'], req.user)) return forbidden()

      await addDataAndFileToRequest(req)
      const body = parseBody(req, req.data)
      const settings = await quickSaleSettings(req)
      const warehouse = await requireWarehouse(req, settings.warehouse)

      // Каса від імені користувача: неактивну чи невидиму відхилить і сама касова операція,
      // а тип каси потрібен для способу оплати замовлення.
      const account = await req.payload.findByID({
        collection: 'cash-accounts',
        id: body.account,
        depth: 0,
        disableErrors: true,
        user: req.user,
        overrideAccess: false,
        req,
      })
      if (!account || account.isActive === false) invalid(req, ['account'])

      req.context[ORDER_PRICE_TYPE_CONTEXT_KEY] = body.priceType ?? settings.priceType
      try {
        const doc = await saveAndShipOrder(req, {
          mode: 'create',
          form: {
            items: body.items,
            warehouse: String(warehouse.id),
            paymentType: account!.kind === 'bank' ? 'transfer' : 'cash',
          },
          ship: { payment: { account: String(account!.id) } },
        })

        return Response.json(
          { doc, message: customT(req.t)('custom:quickSale:sold', { order: doc.orderNumber ?? String(doc.id) }) },
          { status: 201 },
        )
      } finally {
        delete req.context[ORDER_PRICE_TYPE_CONTEXT_KEY]
      }
    } catch (error) {
      return errorResponse(req, error, 'quickSale')
    }
  },
}
