import type { GlobalBeforeChangeHook, GlobalConfig, NumberFieldValidation } from 'payload'

import { adminOnly } from '@/access/adminOnly'
import { hiddenUnlessAdmin } from '@/access/isAdmin'
import { activeExpenseCategoriesOnly } from '@/collections/Finance/ExpenseCategories'
import { percentBpField } from '@/fields/percentBp'
import { validateRelationshipIgnoringAccess } from '@/fields/relationshipValidate'
import { DEFAULT_CARRIER_FEE_BP } from '@/utilities/carrierFee'
import { number } from 'payload/shared'

import { description, label, localized } from '@/i18n'
import { customT } from '@/i18n/labels'

const activeWarehouse = { isActive: { equals: true } }

/**
 * Дата початку обліку ставиться сама при першому вмиканні контролю залишків (runbook, крок 6):
 * в адмінці поле лише для читання. Вже задану дату й явне значення з Local API хук не змінює.
 */
const stampAccountingStart: GlobalBeforeChangeHook = ({ data, originalDoc }) => {
  const enabling = data.stockControlEnabled === true && originalDoc?.stockControlEnabled !== true
  if (enabling && !originalDoc?.accountingStartAt && !data.accountingStartAt) {
    data.accountingStartAt = new Date().toISOString()
  }
  return data
}

export const AccountingSettings: GlobalConfig = {
  slug: 'accounting-settings',
  label: label('custom:global:accountingSettings'),
  access: {
    read: adminOnly,
    update: adminOnly,
  },
  admin: {
    hidden: hiddenUnlessAdmin,
    group: localized('custom:group:stock'),
  },
  hooks: { beforeChange: [stampAccountingStart] },
  fields: [
    {
      name: 'stockControlEnabled',
      label: label('custom:field:stockControlEnabled'),
      type: 'checkbox',
      defaultValue: false,
      admin: {
        description: description('custom:desc:stockControl'),
      },
    },
    {
      name: 'accountingStartAt',
      label: label('custom:field:accountingStartAt'),
      type: 'date',
      admin: {
        readOnly: true,
        date: { pickerAppearance: 'dayAndTime' },
        description: description('custom:desc:accountingStart'),
      },
    },
    {
      name: 'defaultWebWarehouse',
      label: label('custom:field:defaultWebWarehouse'),
      type: 'relationship',
      relationTo: 'warehouses',
      required: true,
      filterOptions: activeWarehouse,
      validate: validateRelationshipIgnoringAccess,
    },
    {
      name: 'defaultAdminWarehouse',
      label: label('custom:field:defaultAdminWarehouse'),
      type: 'relationship',
      relationTo: 'warehouses',
      filterOptions: activeWarehouse,
      validate: validateRelationshipIgnoringAccess,
    },
    {
      name: 'lockedUntil',
      label: label('custom:field:lockedUntil'),
      type: 'date',
      admin: {
        date: { pickerAppearance: 'dayAndTime' },
        description: description('custom:desc:lockedUntil'),
      },
    },
    {
      name: 'reservationDays',
      label: label('custom:field:reservationDays'),
      type: 'number',
      min: 1,
      validate: ((value, options) =>
        typeof value === 'number' && !Number.isInteger(value)
          ? customT(options.req.t)('custom:validation:wholeNumber')
          : number(value, options)) as NumberFieldValidation,
      admin: { description: description('custom:desc:reservationDays') },
    },
    {
      name: 'assignOrderToCreatorIfNoManager',
      label: label('custom:field:assignOrderToCreator'),
      type: 'checkbox',
      defaultValue: false,
    },
    {
      // «Швидка продажа»: склад і тип цін, які сторінка пропонує першими (їх можна змінити для продажу).
      name: 'quickSale',
      label: label('custom:field:quickSale'),
      type: 'group',
      admin: { description: description('custom:desc:quickSale') },
      fields: [
        {
          type: 'row',
          fields: [
            {
              name: 'warehouse',
              label: label('custom:field:quickSaleWarehouse'),
              type: 'relationship',
              relationTo: 'warehouses',
              filterOptions: activeWarehouse,
              validate: validateRelationshipIgnoringAccess,
              admin: { width: '50%' },
            },
            {
              name: 'priceType',
              label: label('custom:field:priceType'),
              type: 'select',
              defaultValue: 'retail',
              options: [
                { label: label('custom:option:priceRetail'), value: 'retail' },
                { label: label('custom:option:priceWholesale'), value: 'wholesale' },
              ],
              admin: { width: '50%' },
            },
          ],
        },
      ],
    },
    {
      // Різниця між надходженням і сумою, зарахованою на рахунок (комісія перевізника), — витрата цієї статті.
      name: 'deliveryFeeCategory',
      label: label('custom:field:deliveryFeeCategory'),
      type: 'relationship',
      relationTo: 'expense-categories',
      filterOptions: { and: [activeExpenseCategoriesOnly, { isSalary: { not_equals: true } }] },
      validate: validateRelationshipIgnoringAccess,
      admin: { description: description('custom:desc:deliveryFeeCategory') },
    },
    // Відсоток галочки «Доставка %» у надходженні: стільки від залишку до сплати утримує перевізник.
    percentBpField({
      name: 'carrierFeeBp',
      label: label('custom:field:carrierFeeBp'),
      defaultValue: DEFAULT_CARRIER_FEE_BP,
      admin: { description: description('custom:desc:carrierFeeBp') },
    }),
    {
      // Шапка накладної замовлення; порожні поля в ній не виводяться.
      name: 'seller',
      label: label('custom:field:seller'),
      type: 'group',
      fields: [
        { name: 'name', label: label('custom:field:sellerName'), type: 'text' },
        { name: 'idno', label: label('custom:field:idno'), type: 'text' },
        { name: 'address', label: label('custom:field:address'), type: 'text' },
        { name: 'phone', label: label('custom:field:phone'), type: 'text' },
      ],
    },
  ],
}
