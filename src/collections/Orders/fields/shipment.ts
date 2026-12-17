import type { Field, TextFieldSingleValidation } from 'payload'

import { adminOrManagerField } from '@/access/adminOrManagerField'
import { customT, description, label } from '@/i18n'
import { COD_STATUSES } from '@/services/novapost/statuses'
import { normalizeTtn, TTN_PATTERN } from '@/services/novapost/ttn'

/** Пише лише система (Local API без перевірки доступу): значення з тіла запиту ігноруються. */
const systemOnly = { create: () => false, update: () => false }

/** Службові поля, яких клієнт не бачить. */
const staffSystemOnly = { ...systemOnly, read: adminOrManagerField }

const filled = (name: string) => (_: unknown, siblingData: Record<string, unknown> | undefined) =>
  Boolean(siblingData?.[name])

/** Швидка продажа видається на місці: номера декларації в неї немає. Уже записаний номер не блокує збереження. */
const validateTtn: TextFieldSingleValidation = (value, { data, previousValue, req }) => {
  if (!value) return true
  if ((data as { quickSale?: unknown } | undefined)?.quickSale === true && value !== previousValue) {
    return customT(req.t)('custom:validation:ttnQuickSale')
  }
  return TTN_PATTERN.test(value) || customT(req.t)('custom:validation:ttnFormat')
}

/**
 * Відправлення замовлення (В28, N7). Номер декларації вводять admin і manager (Q8), решту пише система:
 * `carrier` і `createdVia` ставить `applyShipment`, статус оновлює трекінг (N8, `refreshShipment`).
 * Декларацію можна й створити з адмінки через API (N10, `orderShipment`): тоді `ttnRef`, `createdVia: 'api'`
 * і довідковий `codAmount` пише сервіс.
 * Клієнт бачить номер і статус своїх замовлень (читання замовлення обмежене власником).
 */
export const shipmentField: Field = {
  name: 'shipment',
  label: label('custom:field:shipment'),
  type: 'group',
  admin: {
    position: 'sidebar',
    // У швидкій продажі групи немає; лишається, лише якщо номер уже записаний (щоб його можна було анулювати).
    condition: (data) => data?.quickSale !== true || Boolean(data?.shipment?.ttn),
  },
  fields: [
    {
      name: 'ttn',
      label: label('custom:field:ttn'),
      type: 'text',
      index: true,
      access: { create: adminOrManagerField, update: adminOrManagerField },
      hooks: {
        // До валідації: введений з пробілами чи малими літерами номер приймається.
        beforeValidate: [({ value }) => (value === undefined ? value : normalizeTtn(value))],
      },
      validate: validateTtn,
      admin: { description: description('custom:desc:ttn') },
    },
    {
      // Статус доставки назвою зі словника й кнопка «Оновити статус» (N8); показується, якщо збережено ТТН.
      name: 'trackingPanel',
      type: 'ui',
      admin: {
        disableListColumn: true,
        components: { Field: '@/collections/Orders/components/ShipmentStatus#ShipmentStatus' },
      },
    },
    {
      // «Створити декларацію» через API Nova Post, «Анулювати декларацію» для створеної так (N10),
      // друк маркування й накладної Nova Post за збереженим номером.
      name: 'waybillActions',
      type: 'ui',
      admin: {
        disableListColumn: true,
        components: { Field: '@/collections/Orders/components/ShipmentActions#ShipmentActions' },
      },
    },
    {
      name: 'carrier',
      label: label('custom:field:carrier'),
      type: 'select',
      options: [{ label: label('custom:option:carrierNovaPost'), value: 'novapost' }],
      access: systemOnly,
      admin: { readOnly: true, disableListColumn: true, condition: filled('carrier') },
    },
    {
      // Текст з API румунською; в адмінці назву показує панель `trackingPanel` (зі словника за кодом).
      name: 'statusText',
      label: label('custom:field:shipmentStatus'),
      type: 'text',
      access: systemOnly,
      admin: { readOnly: true, hidden: true },
    },
    {
      name: 'statusCode',
      label: label('custom:field:shipmentStatusCode'),
      type: 'text',
      access: systemOnly,
      admin: { readOnly: true, disableListColumn: true, condition: filled('statusCode') },
    },
    {
      name: 'statusUpdatedAt',
      label: label('custom:field:shipmentStatusUpdatedAt'),
      type: 'date',
      access: systemOnly,
      // Час показує панель `trackingPanel`.
      admin: { readOnly: true, hidden: true },
    },
    {
      // Ідентифікатор відправлення в API (етап 2, N10).
      name: 'ttnRef',
      label: label('custom:field:ttnRef'),
      type: 'text',
      access: staffSystemOnly,
      admin: { readOnly: true, disableListColumn: true, condition: filled('ttnRef') },
    },
    {
      // Сума накладеного платежу, лише для довідки (Q11): оплату вносять касовою операцією.
      name: 'codAmount',
      label: label('custom:field:codAmount'),
      type: 'number',
      access: staffSystemOnly,
      admin: { readOnly: true, disableListColumn: true, condition: filled('codAmount') },
    },
    {
      // Стан накладеного платежу й перевірка зарахування (статуси 10/11) кнопкою в адмінці.
      name: 'codPanel',
      type: 'ui',
      admin: {
        disableListColumn: true,
        components: { Field: '@/collections/Orders/components/CodStatus#CodStatus' },
      },
    },
    {
      // Стан накладеного платежу з Nova Post (`checkCodStatus`); в адмінці його показує панель `codPanel`.
      name: 'codStatus',
      label: label('custom:field:codStatus'),
      type: 'select',
      options: COD_STATUSES.map((value) => ({ label: label(`custom:codStatus:${value}`), value })),
      access: staffSystemOnly,
      admin: { readOnly: true, hidden: true },
    },
    {
      name: 'codCheckedAt',
      label: label('custom:field:codCheckedAt'),
      type: 'date',
      access: staffSystemOnly,
      admin: { readOnly: true, hidden: true },
    },
    {
      name: 'createdVia',
      label: label('custom:field:shipmentCreatedVia'),
      type: 'select',
      options: [
        { label: label('custom:option:shipmentManual'), value: 'manual' },
        { label: label('custom:option:shipmentApi'), value: 'api' },
      ],
      access: staffSystemOnly,
      admin: { readOnly: true, disableListColumn: true, condition: filled('createdVia') },
    },
  ],
}
