import { CollectionOverride } from '@payloadcms/plugin-ecommerce/types'
import type { FieldAccess, PayloadRequest, TextFieldValidation } from 'payload'
import { email, text } from 'payload/shared'

import { createOrder } from '@/collections/Orders/endpoints/createOrder'
import { acceptPayment, acceptPaymentState } from '@/collections/Orders/endpoints/acceptPayment'
import { getOrderPayments } from '@/collections/Orders/endpoints/getOrderPayments'
import { getOrderInvoice } from '@/collections/Orders/endpoints/getOrderInvoice'
import { markOrderRead } from '@/collections/Orders/endpoints/markOrderRead'
import { refreshShipment } from '@/collections/Orders/endpoints/refreshShipment'
import { cancelShipment, createShipment, printShipment, shipmentPreview } from '@/collections/Orders/endpoints/orderShipment'
import { quickSale, quickSaleConfig, quickSaleProducts } from '@/collections/Orders/endpoints/quickSale'
import { shipExistingOrder, shipNewOrder, shipPreview } from '@/collections/Orders/endpoints/shipOrder'
import { setOrderNumber } from '@/collections/Orders/hooks/setOrderNumber'
import { getMyOrders } from '@/collections/Orders/endpoints/getMyOrders'
import { reservationSummary } from '@/endpoints/reservationSummary'
import { sendNewOrderNotification } from '@/collections/Orders/hooks/sendNewOrderNotification'
import { assignAccountingFields } from '@/collections/Orders/hooks/assignAccountingFields'
import { postOrderStock } from '@/collections/Orders/hooks/postOrderStock'
import { guardOrderSettlement } from '@/collections/Orders/hooks/guardOrderSettlement'
import { writeOrderStockMoves } from '@/collections/Orders/hooks/writeOrderStockMoves'
import {
  cancelOrderStock,
  prepareOrderCancel,
  releaseCancelledReservation,
} from '@/collections/Orders/hooks/cancelOrderStock'
import { forbidDeletePosted } from '@/collections/Orders/hooks/forbidDeletePosted'
import { releaseOrderReservation } from '@/collections/Orders/hooks/releaseOrderReservation'
import { settleCustomerBalance } from '@/collections/Orders/hooks/settleCustomerBalance'
import { guardManagerOrderUpdate } from '@/collections/Orders/hooks/guardManagerOrderUpdate'
import { guardPostedOrder } from '@/collections/Orders/hooks/guardPostedOrder'
import { touchSourceAddress } from '@/collections/Orders/hooks/touchSourceAddress'
import { applyShipment } from '@/collections/Orders/hooks/applyShipment'
import { shipmentField } from '@/collections/Orders/fields/shipment'
import { deliveryMethodOf, usesDivision } from '@/collections/Addresses/deliveryTypes'
import { normalizeShippingMethod } from '@/services/addresses/shippingSnapshot'
import { populatePricesAndTotal } from '@/collections/Orders/hooks/populatePricesAndTotal' // Імпортуємо наш новий хук
import { adminOnly } from '@/access/adminOnly'
import { guardSortFields } from '@/hooks/guardSortFields'
import { adminOnlyFieldAccess } from '@/access/adminOnlyFieldAccess'
import { adminOrCustomerOwner } from '@/access/adminOrCustomerOwner'
import { adminOrManager } from '@/access/adminOrManager'
import { adminOrManagerField } from '@/access/adminOrManagerField'
import { checkRole } from '@/access/utilities'
import { moneyField } from '@/fields/money'
import { collectionLabels, description, label, localized } from '@/i18n'

/**
 * Джерело й автор задаються при створенні й далі не змінюються (REST; хук тримає те саме для Local API).
 * Менеджер бачить їх і обирає склад, створюючи замовлення в адмінці (розд. 2.5, 9.3).
 */
const adminCreateOnly = { read: adminOrManagerField, create: adminOrManagerField, update: () => false }

/** Поля резерву (В23): бачать admin і manager, змінюють лише хуки (Local API без перевірки доступу). */
const reservationFieldAccess = { read: adminOrManagerField, create: () => false, update: () => false }

/** Кредит при проведенні (В24): бачать admin і manager, пише лише `guardOrderSettlement`. */
const creditFieldAccess = reservationFieldAccess

/** Облікові поля групи `accounting` без резерву: лише admin (собівартість, виручка). */
const adminOnlyRead = { read: adminOnlyFieldAccess }

/** Склад можна змінити, поки замовлення не відвантажене й не оплачене (В22); інакше його тримають хуки. */
const adminOrManagerWarehouse = { read: adminOrManagerField, create: adminOrManagerField, update: adminOrManagerField }

/** Лише admin, manager або власник замовлення: `paidBani`, `paymentState`. */
const adminOrOwnerRead: FieldAccess = ({ req: { user }, doc }) => {
  if (!user) return false
  if (checkRole(['admin', 'manager'], user)) return true
  const customer = doc?.customer
  return String(typeof customer === 'object' && customer ? customer.id : customer) === String(user.id)
}

/** Адреса обов'язкова лише для замовлень сайту; з адмінки (продаж у магазині) вона опційна. */
const isWebOrder = (options: { data?: unknown; req?: { context?: Record<string, unknown> } }) =>
  (options.data as { source?: string } | undefined)?.source === 'web' ||
  options.req?.context?.orderSource === 'web'

const addressText: TextFieldValidation = (value, options) =>
  text(value, { ...options, required: isWebOrder(options) })

type ShippingSiblings = { deliveryMethod?: string | null; deliveryType?: string | null } | undefined

/** Місто й адреса обов'язкові для замовлення сайту, крім способу «інший» (Q21): там адреси немає. */
const placeText: TextFieldValidation = (value, options) =>
  text(value, {
    ...options,
    required: isWebOrder(options) && deliveryMethodOf(options.siblingData as ShippingSiblings) !== 'other',
  })

const isNovaPost = (siblingData: ShippingSiblings) => deliveryMethodOf(siblingData) === 'novapost'

/** Населений пункт Nova Post є в знімку для будь-якого способу доставки Nova Post. */
const showSettlement = (siblingData: ShippingSiblings) => isNovaPost(siblingData) && Boolean(siblingData?.deliveryType)

const showDivision = (siblingData: ShippingSiblings) => isNovaPost(siblingData) && usesDivision(siblingData?.deliveryType)

const settlementAdmin = { hidden: true, condition: (_: unknown, siblingData: ShippingSiblings) => showSettlement(siblingData) }

const divisionAdmin = { hidden: true, condition: (_: unknown, siblingData: ShippingSiblings) => showDivision(siblingData) }

const addressEmail =(value: string | null | undefined, options: Parameters<typeof email>[1]) =>
  email(value, { ...options, required: isWebOrder(options) })

export const OrdersCollection: CollectionOverride = ({ defaultCollection }) => ({
  ...defaultCollection,
  slug: 'orders',
  labels: collectionLabels('custom:collection:orders:singular', 'custom:collection:orders:plural'),
  // Розд. 11: manager створює в адмінці й бачить усі; update обмежує `guardManagerOrderUpdate`.
  // Публічний `createOrder` пише через Local API і від цих прав не залежить.
  access: {
    create: adminOrManager,
    read: (args) => adminOrManager(args) || adminOrCustomerOwner(args),
    update: adminOrManager,
    delete: adminOnly,
  },
  admin: {
    // Заголовок документа й поле пошуку списку; у полях вибору замовлення теж показується номер.
    useAsTitle: 'orderNumber',
    // Колонки для нових користувачів; збережені налаштування колонок у профілі мають пріоритет.
    defaultColumns: ['orderNumber', 'createdAt', 'customer', 'total', 'status', 'paymentState', 'items'],
    // Кнопки швидких фільтрів за статусом і датою над таблицею.
    components: {
      beforeListTable: ['@/collections/Orders/components/list/QuickFilters#OrdersQuickFilters'],
      // Прийом оплати й «Зберегти і провести» (В24) — у панелі керування документом, безпосередньо перед «Зберегти».
      edit: {
        beforeDocumentControls: [
          '@/collections/Orders/components/MarkOrderRead#MarkOrderRead',
          '@/collections/Orders/components/PrintInvoiceButton#PrintInvoiceButton',
          '@/collections/Orders/components/AcceptPaymentButton#AcceptPaymentButton',
          '@/collections/Orders/components/ShipOrderButton#ShipOrderButton',
        ],
      },
    },
    group: localized('custom:group:ecommerce'),
  },
  fields: [
    {
      name: 'customer',
      label: label('custom:field:customer'),
      type: 'relationship',
      relationTo: 'users',
      index: true,
      admin: {
        position: 'sidebar',
        components: { Cell: '@/collections/Orders/components/list/CustomerNameCell#OrderCustomerNameCell' },
      },
    },
    {
      name: 'status',
      label: label('custom:term:status'),
      type: 'select',
      options: [
        { label: label('custom:status:pending'), value: 'pending' },
        { label: label('custom:status:backorder'), value: 'backorder' },
        { label: label('custom:status:shipped'), value: 'shipped' },
        { label: label('custom:status:cancelled'), value: 'cancelled' },
      ],
      defaultValue: 'pending',
      admin: {
        position: 'sidebar',
        components: {
          Cell: '@/collections/Orders/components/list/StatusCell#OrderStatusCell',
          afterInput: ['@/collections/Orders/components/StatusPostedMark#StatusPostedMark'],
        },
      },
    },
    {
      name: 'warehouse',
      label: label('custom:term:warehouse'),
      type: 'relationship',
      relationTo: 'warehouses',
      index: true,
      // У формі створення підставляємо склад з налаштувань обліку; хук `assignAccountingFields` робить те саме, якщо поле порожнє.
      defaultValue: async ({ req }: { req: PayloadRequest }) => {
        const settings = await req.payload.findGlobal({ slug: 'accounting-settings', depth: 0, req })
        const warehouse = settings.defaultAdminWarehouse
        return (typeof warehouse === 'object' ? warehouse?.id : warehouse) ?? undefined
      },
      access: adminOrManagerWarehouse,
      admin: { position: 'sidebar' },
    },
    // Відправлення в бічній панелі одразу під складом, під ним — стан оплати.
    shipmentField,
    {
      name: 'paymentState',
      label: label('custom:field:paymentState'),
      type: 'select',
      defaultValue: 'unpaid',
      options: [
        { label: label('custom:option:paymentUnpaid'), value: 'unpaid' },
        { label: label('custom:option:paymentPartial'), value: 'partial' },
        { label: label('custom:option:paymentPaid'), value: 'paid' },
      ],
      access: { read: adminOrOwnerRead, create: adminOnlyFieldAccess, update: adminOnlyFieldAccess },
      admin: {
        readOnly: true,
        position: 'sidebar',
        components: {
          Cell: '@/collections/Orders/components/list/PaymentStateCell#OrderPaymentStateCell',
          Field: '@/collections/Orders/components/PaymentStateField#PaymentStateField',
        },
      },
    },
    {
      name: 'total',
      label: label('custom:term:total'),
      type: 'number',
      required: true,
      admin: {
        position: 'sidebar',
        components: { Cell: '@/collections/Orders/components/list/TotalCell#OrderTotalCell' },
        readOnly: true, // Загальну суму теж краще зробити readonly, оскільки вона рахується автоматично
      },
    },
    {
      name: 'orderNumber',
      label: label('custom:field:orderNumber'),
      type: 'text',
      unique: true,
      admin: {
        readOnly: true,
        position: 'sidebar',
      },
    },
    {
      name: 'orderLogic',
      type: 'ui',
      admin: {
        components: {
          Field: '@/collections/Orders/components/OrderManager#OrderManager',
        },
      },
    },
    {
      name: 'reservationBanner',
      type: 'ui',
      admin: {
        components: {
          Field: '@/collections/Orders/components/ReservationBanner#ReservationBanner',
        },
      },
    },
    {
      name: 'telegramMessageId',
      label: label('custom:field:telegramMessageId'),
      type: 'text',
      admin: {
        readOnly: true,
        position: 'sidebar',
      },
    },
    {
      name: 'items',
      label: label('custom:field:items'),
      type: 'array',
      admin: {
        className: 'order-items-field',
        components: {
          Cell: '@/collections/Orders/components/list/ItemsCell#OrderItemsCell',
          RowLabel: '@/collections/Orders/components/ItemsRowLabel#OrderItemRowLabel',
        },
      },
      fields: [
        {
          type: 'row',
          fields: [
            {
              name: 'product',
              label: label('custom:term:product'),
              type: 'relationship',
              relationTo: 'products',
              required: true,
              admin: {
                sortOptions: 'title',
                allowCreate: false,
                width: '70%',
                components: {
                  // Пошук як у швидкій продажі: доступний залишок видно вже у випадаючому списку.
                  Field: {
                    path: '@/components/ProductPicker#ProductPicker',
                    clientProps: { warehousePath: 'warehouse', reservedPath: 'accounting.reservedItems' },
                  },
                },
              },
            },
            {
              name: 'quantity',
              label: label('custom:term:quantity'),
              type: 'number',
              required: true,
              admin: {
                width: '15%',
              },
            },
            {
              name: 'price',
              label: label('custom:field:price'),
              type: 'number',
              required: true,
              // Для manager лише читання (розд. 9.3, В7); ціну каталогу ставить `populatePricesAndTotal`.
              access: { create: adminOnlyFieldAccess, update: adminOnlyFieldAccess },
              admin: {
                components: {
                  Field: '@/collections/Orders/components/PriceField#PriceField',
                },
                width: '15%',
                // За бажанням можна увімкнути readOnly, щоб ціну не редагували вручну:
                // readOnly: true,
              },

            },
          ],
        },
      ],
    },
    {
      name: 'paymentMoves',
      type: 'ui',
      admin: {
        disableListColumn: true,
        components: {
          Field: '@/collections/Orders/components/OrderPayments#OrderPayments',
        },
      },
    },
    {
      type: 'row',
      fields: [
        {
          name: 'paymentType',
          label: label('custom:field:paymentType'),
          type: 'select',
          options: [
            { label: label('custom:option:paymentCash'), value: 'cash' },
            { label: label('custom:option:paymentTransfer'), value: 'transfer' },
          ],
          admin: { width: '50%' },
        },
        {
          name: 'discount',
          label: label('custom:field:discount'),
          type: 'number',
          admin: { width: '50%' },
        },
      ],
    },
    {
      name: 'SRL',
      label: label('custom:field:srl'),
      type: 'text',
      admin: { condition: (data) => data?.paymentType === 'transfer' },
    },
    {
      name: 'shippingAddress',
      label: label('custom:field:shippingAddress'),
      type: 'group',
      hooks: {
        beforeValidate: [
          ({ value }) => (value && typeof value === 'object' ? normalizeShippingMethod(value as Record<string, unknown>) : value),
        ],
      },
      fields: [
        { name: 'name', label: label('custom:field:fullName'), type: 'text', validate: addressText },
        {
          type: 'row',
          fields: [
            { name: 'phone', label: label('custom:field:phone'), type: 'text', validate: addressText, admin: { width: '50%' } },
            { name: 'email', label: label('custom:field:email'), type: 'email', validate: addressEmail, admin: { width: '50%' } },
          ],
        },
        // Спосіб доставки (Q21): спочатку Nova Post / інший / самовивіз, для Nova Post — тип доставки.
        // Знімок адреси Nova Post (В28, N5). У старих замовленнях (до F3) поля порожні.
        {
          type: 'row',
          fields: [
            {
              name: 'deliveryMethod',
              label: label('custom:field:deliveryMethod'),
              type: 'select',
              options: [
                { label: label('custom:option:deliveryNovaPost'), value: 'novapost' },
                { label: label('custom:option:deliveryOther'), value: 'other' },
                { label: label('custom:option:deliveryPickup'), value: 'pickup' },
              ],
              admin: { width: '33%' },
            },
            {
              name: 'deliveryType',
              label: label('custom:field:deliveryType'),
              type: 'select',
              options: [
                { label: label('custom:option:deliveryWarehouse'), value: 'warehouse' },
                { label: label('custom:option:deliveryPostomat'), value: 'postomat' },
                { label: label('custom:option:deliveryCourier'), value: 'courier' },
              ],
              admin: { width: '34%', condition: (_, siblingData) => isNovaPost(siblingData) },
            },
            {
              name: 'country',
              label: label('custom:field:country'),
              type: 'select',
              options: [{ label: label('custom:option:countryMoldova'), value: 'MD' }],
              admin: { width: '33%', condition: (_, siblingData) => showSettlement(siblingData) },
            },
          ],
        },
        // Підстановка адреси клієнта, збережені адреси й пошук пункту Nova Post (N9). Даних не зберігає.
        {
          name: 'shippingFromCustomer',
          type: 'ui',
          admin: {
            disableListColumn: true,
            components: {
              Field: '@/collections/Orders/components/ShippingFromCustomer#ShippingFromCustomer',
            },
          },
        },
        // Населений пункт і пункт видачі заповнює лише пошук у `shippingFromCustomer`, він же їх і показує.
        { name: 'settlementName', label: label('custom:field:settlement'), type: 'text', admin: settlementAdmin },
        { name: 'settlementRegion', label: label('custom:field:region'), type: 'text', admin: settlementAdmin },
        { name: 'settlementRef', label: label('custom:field:novaPostId'), type: 'text', admin: settlementAdmin },
        { name: 'divisionName', label: label('custom:field:division'), type: 'text', admin: divisionAdmin },
        { name: 'divisionNumber', label: label('custom:term:number'), type: 'text', admin: divisionAdmin },
        {
          name: 'divisionCategory',
          label: label('custom:field:divisionCategory'),
          type: 'select',
          options: [
            { label: label('custom:option:divisionPostBranch'), value: 'PostBranch' },
            { label: label('custom:option:divisionCargoBranch'), value: 'CargoBranch' },
            { label: label('custom:option:divisionPudo'), value: 'PUDO' },
            { label: label('custom:option:deliveryPostomat'), value: 'Postomat' },
          ],
          admin: divisionAdmin,
        },
        { name: 'divisionRef', label: label('custom:field:novaPostId'), type: 'text', admin: divisionAdmin },
        { name: 'divisionAddress', label: label('custom:field:divisionAddress'), type: 'text', admin: divisionAdmin },
        {
          type: 'row',
          admin: { condition: (_, siblingData) => isNovaPost(siblingData) && siblingData?.deliveryType === 'courier' },
          fields: [
            { name: 'street', label: label('custom:field:street'), type: 'text', admin: { width: '40%' } },
            { name: 'house', label: label('custom:field:house'), type: 'text', admin: { width: '20%' } },
            { name: 'apartment', label: label('custom:field:apartment'), type: 'text', admin: { width: '20%' } },
            { name: 'postalCode', label: label('custom:field:postalCode'), type: 'text', admin: { width: '20%' } },
          ],
        },
        // Читабельний текст адреси: для нового формату його складає `buildShippingSnapshot`.
        // Для іншого способу й самовивозу тут можна записати домовленість з клієнтом.
        { name: 'city', label: label('custom:field:city'), type: 'text', validate: placeText },
        { name: 'address', label: label('custom:field:address'), type: 'text', validate: placeText },
      ],
    },
    {
      // Збережена адреса клієнта, з якої взято знімок (N5). Після видалення адреси знімок лишається.
      name: 'sourceAddress',
      label: label('custom:field:sourceAddress'),
      type: 'relationship',
      relationTo: 'addresses',
      access: { create: adminOrManagerField, update: adminOrManagerField },
      admin: { readOnly: true },
    },
    { name: 'comment', label: label('custom:term:comment'), type: 'text' },
    {
      name: 'promoCodeApplied',
      label: label('custom:field:promoCodeApplied'),
      type: 'text',
      // Промокод застосовує лише сайт: у формі створення з адмінки поле не потрібне.
      admin: { condition: (data) => data?.source === 'web' },
    },
    {
      name: 'source',
      label: label('custom:field:source'),
      type: 'select',
      options: [
        { label: label('custom:option:sourceWeb'), value: 'web' },
        { label: label('custom:option:sourceAdmin'), value: 'admin' },
      ],
      access: adminCreateOnly,
      admin: { readOnly: true, position: 'sidebar' },
    },
    {
      // Ставить лише `assignAccountingFields` за контекстом ендпоінта швидкої продажі; мітка в списку замовлень.
      name: 'quickSale',
      label: label('custom:field:quickSale'),
      type: 'checkbox',
      access: adminCreateOnly,
      admin: { readOnly: true, position: 'sidebar', condition: (data) => data?.quickSale === true },
    },
    {
      // Мова сайту, якою клієнт оформив замовлення; пише лише `createOrder`. У списку й Telegram — після імені: «[ro]».
      name: 'clientLocale',
      label: label('custom:field:clientLocale'),
      type: 'select',
      options: [
        { label: 'ru', value: 'ru' },
        { label: 'ro', value: 'ro' },
      ],
      access: reservationFieldAccess,
      admin: { hidden: true, disableListColumn: true, disableListFilter: true },
    },
    {
      // Нове замовлення сайту, яке ще ніхто з персоналу не відкрив. Ставить `assignAccountingFields`, знімає `markOrderRead`.
      name: 'unread',
      label: label('custom:field:unread'),
      type: 'checkbox',
      index: true,
      access: reservationFieldAccess,
      admin: { hidden: true, disableListColumn: true, disableListFilter: true },
    },
    {
      name: 'createdBy',
      label: label('custom:field:createdBy'),
      type: 'relationship',
      relationTo: 'users',
      access: adminCreateOnly,
      admin: { readOnly: true, position: 'sidebar' },
    },
    {
      name: 'manager',
      label: label('custom:term:managerSnapshot'),
      type: 'relationship',
      relationTo: 'users',
      access: adminCreateOnly,
      admin: { readOnly: true, position: 'sidebar', description: description('custom:desc:managerSnapshot') },
    },
    {
      name: 'paidBani',
      label: label('custom:field:paidBani'),
      type: 'number',
      defaultValue: 0,
      access: { read: adminOrOwnerRead, create: adminOnlyFieldAccess, update: adminOnlyFieldAccess },
      admin: { readOnly: true, position: 'sidebar' },
    },
    {
      name: 'accounting',
      label: label('custom:field:accounting'),
      type: 'group',
      // Групу бачить і manager (знімок резерву, В23); решта полів лишається лише для admin.
      access: { read: adminOrManagerField, create: adminOnlyFieldAccess, update: adminOnlyFieldAccess },
      admin: { readOnly: true },
      fields: [
        { name: 'stockTracked', label: label('custom:field:stockTracked'), type: 'checkbox', access: adminOnlyRead },
        { name: 'stockPostedAt', label: label('custom:field:stockPostedAt'), type: 'date', index: true, access: adminOnlyRead },
        moneyField({ name: 'cogsBani', label: label('custom:field:cogsBani'), access: adminOnlyRead }),
        moneyField({ name: 'revenueBani', label: label('custom:field:revenueBani'), access: adminOnlyRead }),
        { name: 'cancelledAt', label: label('custom:field:cancelledAt'), type: 'date', access: adminOnlyRead },
        // Резерв товару (В23): пише лише система (хуки), через API поля не змінюються.
        {
          name: 'reservedItems',
          label: label('custom:field:reservedItems'),
          type: 'array',
          access: reservationFieldAccess,
          admin: { readOnly: true },
          fields: [
            { name: 'product', label: label('custom:term:product'), type: 'relationship', relationTo: 'products', required: true },
            { name: 'warehouse', label: label('custom:term:warehouse'), type: 'relationship', relationTo: 'warehouses', required: true },
            { name: 'qty', label: label('custom:term:quantity'), type: 'number', required: true },
          ],
        },
        { name: 'reservedAt', label: label('custom:field:reservedAt'), type: 'date', access: reservationFieldAccess, admin: { readOnly: true } },
        {
          name: 'shortages',
          label: label('custom:field:shortages'),
          type: 'array',
          access: reservationFieldAccess,
          admin: { readOnly: true },
          fields: [
            { name: 'product', label: label('custom:term:product'), type: 'relationship', relationTo: 'products', required: true },
            { name: 'warehouse', label: label('custom:term:warehouse'), type: 'relationship', relationTo: 'warehouses', required: true },
            { name: 'requested', label: label('custom:field:requested'), type: 'number', required: true },
            { name: 'available', label: label('custom:field:available'), type: 'number', required: true },
          ],
        },
        // Кредит при проведенні (В24): залишок, відвантажений без оплати, хто й коли його дозволив.
        moneyField({ name: 'creditBani', label: label('custom:field:creditBani'), access: creditFieldAccess, admin: { readOnly: true } }),
        {
          name: 'creditApprovedBy',
          label: label('custom:field:creditApprovedBy'),
          type: 'relationship',
          relationTo: 'users',
          access: creditFieldAccess,
          admin: { readOnly: true },
        },
        { name: 'creditApprovedAt', label: label('custom:field:creditApprovedAt'), type: 'date', access: creditFieldAccess, admin: { readOnly: true } },
      ],
    },
  ],
  indexes: [{ fields: ['manager', 'createdAt'] }],
  endpoints: [createOrder, getMyOrders, acceptPayment, acceptPaymentState, getOrderPayments, getOrderInvoice, reservationSummary, shipPreview, shipNewOrder, shipExistingOrder, quickSaleConfig, quickSaleProducts, quickSale, markOrderRead, refreshShipment, shipmentPreview, createShipment, cancelShipment, printShipment],
  hooks: {
    beforeOperation: [guardSortFields],
    // Додаємо хук перед збереженням замовлення.
    // Важливо: setOrderNumber має виконуватись або до, або після, порядок можна скоригувати за потреби.
    beforeChange: [
      guardManagerOrderUpdate,
      applyShipment,
      setOrderNumber,
      guardPostedOrder,
      prepareOrderCancel,
      populatePricesAndTotal,
      assignAccountingFields,
      postOrderStock,
      guardOrderSettlement,
      releaseCancelledReservation,
    ],
    afterChange: [writeOrderStockMoves, cancelOrderStock, settleCustomerBalance, touchSourceAddress, sendNewOrderNotification],
    beforeDelete: [forbidDeletePosted, releaseOrderReservation],
  },
})