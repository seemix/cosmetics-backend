import { addDataAndFileToRequest, APIError, type Endpoint, type PayloadRequest, type Where } from 'payload'

import { checkRole } from '@/access/utilities'
import { saveAndShipOrder } from '@/collections/Orders/endpoints/shipOrder'
import { ORDER_QUICK_SALE_CONTEXT_KEY } from '@/collections/Orders/hooks/assignAccountingFields'
import { ORDER_PRICE_TYPE_CONTEXT_KEY } from '@/collections/Orders/hooks/populatePricesAndTotal'
import { customT, type CustomTranslationsKeys } from '@/i18n'
import { isPriceType, productPriceByType, type PriceType } from '@/services/price.service'
import { relationID } from '@/services/orders/orderState'
import { errorResponse } from '@/utilities/errorResponse'
import { toBani } from '@/utilities/money'

/** Налаштування сторінки «Швидка продажа»: `warehouse` — склад за замовчуванням з налаштувань, якщо він активний. */
export type QuickSaleConfig = {
  warehouse: string | null
  warehouses: Array<{ id: string; name: string }>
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
  /** Склад списання; без нього — склад з налаштувань. */
  warehouse?: string
  /** Знижка на весь продаж, MDL (до бана); менша за суму продажу. */
  discount?: number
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

/**
 * Склад продажу: обраний (неіснуючий чи неактивний — 400) або з налаштувань (не задано чи неактивний — 409).
 */
const requireWarehouse = async (req: PayloadRequest, chosen: string | undefined, fallback: string | null) => {
  const id = chosen ?? fallback
  const doc = id ? await req.payload.findByID({ collection: 'warehouses', id, depth: 0, disableErrors: true, req }) : null
  if (!doc || doc.isActive === false) {
    if (chosen) invalid(req, ['warehouse'])
    fail(req, 'custom:error:quickSaleNoWarehouse', 409)
  }
  return doc!
}

/**
 * `GET /api/orders/quick-sale`: склад і тип цін з налаштувань, активні склади й каси для сторінки
 * «Швидка продажа». Admin і manager; склади й каси читаються від імені користувача (manager бачить каси без залишку, В19).
 */
export const quickSaleConfig: Endpoint = {
  path: '/quick-sale',
  method: 'get',
  handler: async (req: PayloadRequest): Promise<Response> => {
    try {
      if (!checkRole(['admin', 'manager'], req.user)) return forbidden()

      const settings = await quickSaleSettings(req)
      const warehouses = await req.payload.find({
        collection: 'warehouses',
        where: { isActive: { equals: true } },
        sort: ['sortOrder', 'name'],
        pagination: false,
        depth: 0,
        user: req.user,
        overrideAccess: false,
        req,
      })
      const accounts = await req.payload.find({
        collection: 'cash-accounts',
        where: { and: [{ isActive: { equals: true } }, { availableForQuickSale: { equals: true } }] },
        sort: 'name',
        pagination: false,
        depth: 0,
        user: req.user,
        overrideAccess: false,
        req,
      })

      const body: QuickSaleConfig = {
        warehouse: warehouses.docs.some((doc) => String(doc.id) === settings.warehouse) ? settings.warehouse : null,
        warehouses: warehouses.docs.map((doc) => ({ id: String(doc.id), name: doc.name })),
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
 * `GET /api/orders/quick-sale/products?q=<текст>&priceType=<retail|wholesale>&warehouse=<id>` або `?ids=<id,id>`:
 * товари за назвою чи артикулом (до 20) або за id (щоб перерахувати кошик при зміні типу цін).
 * Ціна за типом цін, як її поставить замовлення, і доступний залишок (qty − резерв) на обраному складі
 * (без нього — на складі з налаштувань).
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
      if (query.warehouse !== undefined && (typeof query.warehouse !== 'string' || !OBJECT_ID.test(query.warehouse))) errors.push('warehouse')
      if (errors.length > 0) invalid(req, errors)

      const settings = await quickSaleSettings(req)
      const priceType = isPriceType(rawPriceType) ? rawPriceType : settings.priceType
      const warehouse = typeof query.warehouse === 'string' ? query.warehouse : settings.warehouse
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
        warehouse && productIds.length
          ? await req.payload.find({
              collection: 'stock-balances',
              where: { and: [{ warehouse: { equals: warehouse } }, { product: { in: productIds } }] },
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
  const { items, account, priceType, warehouse, discount } = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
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
  if (warehouse !== undefined && (typeof warehouse !== 'string' || !OBJECT_ID.test(warehouse))) errors.push('warehouse')
  if (
    discount !== undefined &&
    (typeof discount !== 'number' || !Number.isFinite(discount) || discount < 0 || toBani(discount) / 100 !== discount)
  )
    errors.push('discount')
  if (errors.length > 0) invalid(req, errors)

  return {
    items: (items as QuickSaleBody['items']).map(({ product, quantity }) => ({ product, quantity })),
    account: account as string,
    priceType: priceType as PriceType | undefined,
    warehouse: warehouse as string | undefined,
    discount: discount as number | undefined,
  }
}

/**
 * Знижка має бути меншою за суму продажу за цінами, які поставить замовлення (`populatePricesAndTotal`):
 * інакше сума замовлення обнулилася б. Невідомі товари тут не рахуються, їх відхилить збереження замовлення.
 */
const assertDiscountBelowSubtotal = async (req: PayloadRequest, body: QuickSaleBody, priceType: PriceType, discountBani: number) => {
  const products = await req.payload.find({
    collection: 'products',
    where: { id: { in: body.items.map((item) => item.product) } },
    pagination: false,
    depth: 0,
    select: { retailPrice: true, wholesalePrice: true },
    req,
  })
  const prices = new Map(products.docs.map((product) => [String(product.id), toBani(productPriceByType(product, priceType))]))
  const subtotalBani = body.items.reduce((sum, item) => sum + (prices.get(item.product) ?? 0) * item.quantity, 0)
  if (discountBani >= subtotalBani) fail(req, 'custom:quickSale:discountTooBig', 400)
}

/**
 * `POST /api/orders/quick-sale` (`QuickSaleBody`): продаж без клієнта за один запит. Замовлення
 * з адмінки на обраний склад (за замовчуванням з налаштувань), ціни за обраним типом (за замовчуванням з налаштувань),
 * знижка на весь продаж (менша за суму), повна оплата в обрану касу й відвантаження: той самий шлях, що «Зберегти і провести»
 * (`saveAndShipOrder`, від імені користувача, в одній транзакції), без сповіщень (лист, Telegram).
 * Відповідь `{ doc, message }`.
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
      const warehouse = await requireWarehouse(req, body.warehouse, settings.warehouse)

      // Каса від імені користувача: неактивну чи невидиму відхилить і сама касова операція,
      // а тип каси потрібен для способу оплати замовлення. Каса без `availableForQuickSale` не підходить.
      const account = await req.payload.findByID({
        collection: 'cash-accounts',
        id: body.account,
        depth: 0,
        disableErrors: true,
        user: req.user,
        overrideAccess: false,
        req,
      })
      if (!account || account.isActive === false || account.availableForQuickSale !== true) invalid(req, ['account'])

      const priceType = body.priceType ?? settings.priceType
      const discountBani = body.discount ? toBani(body.discount) : 0
      if (discountBani > 0) await assertDiscountBelowSubtotal(req, body, priceType, discountBani)

      req.context[ORDER_PRICE_TYPE_CONTEXT_KEY] = priceType
      // Позначка `quickSale`: мітка в списку замовлень і без сповіщень (лист, Telegram).
      req.context[ORDER_QUICK_SALE_CONTEXT_KEY] = true
      try {
        const doc = await saveAndShipOrder(req, {
          mode: 'create',
          form: {
            items: body.items,
            warehouse: String(warehouse.id),
            paymentType: account!.kind === 'bank' ? 'transfer' : 'cash',
            ...(discountBani > 0 ? { discount: discountBani / 100 } : {}),
          },
          ship: { payment: { account: String(account!.id) } },
        })

        return Response.json(
          { doc, message: customT(req.t)('custom:quickSale:sold', { order: doc.orderNumber ?? String(doc.id) }) },
          { status: 201 },
        )
      } finally {
        delete req.context[ORDER_PRICE_TYPE_CONTEXT_KEY]
        delete req.context[ORDER_QUICK_SALE_CONTEXT_KEY]
      }
    } catch (error) {
      return errorResponse(req, error, 'quickSale')
    }
  },
}
