import type { CollectionOverride } from '@payloadcms/plugin-ecommerce/types'
import type { SelectFieldSingleValidation, TextFieldValidation } from 'payload'
import { text } from 'payload/shared'

import { hiddenUnlessAdminOrManager } from '@/access/isAdmin'
import { guardSortFields } from '@/hooks/guardSortFields'
import { collectionLabels, customT, description, label, localized } from '@/i18n'

import { createAddresses, deleteAddresses, readOrUpdateAddresses } from './access'
import { DIVISION_CATEGORIES, usesDivision } from './deliveryTypes'
import { getDefaultAddress } from './endpoints/getDefaultAddress'
import { assignAddressCustomer } from './hooks/assignAddressCustomer'
import { enforceAddressLimit } from './hooks/enforceAddressLimit'
import { normalizeAddress } from './hooks/normalizeAddress'

type AddressData = { deliveryType?: string; division?: { category?: string } }

const deliveryTypeOf = (data: unknown) => (data as AddressData | undefined)?.deliveryType

/** Поле, обов'язкове лише для пункту Nova Post (відділення або поштомат). */
const requiredForDivision: TextFieldValidation = (value, options) => {
  if (!usesDivision(deliveryTypeOf(options.data))) return true
  if (!value) return customT(options.req.t)('custom:validation:divisionRequired')
  return text(value, options)
}

/** Поле, обов'язкове лише для кур'єрської доставки. */
const requiredForCourier: TextFieldValidation = (value, options) => {
  if (deliveryTypeOf(options.data) !== 'courier') return true
  if (!value || !String(value).trim()) return customT(options.req.t)('custom:validation:requiredForCourier')
  return text(value, options)
}

/** Категорія пункту має відповідати способу доставки (Q17): поштомат — лише `Postomat`. */
const divisionCategoryMatches: SelectFieldSingleValidation = (value, { data, req }) => {
  const deliveryType = deliveryTypeOf(data)
  if (!usesDivision(deliveryType)) return true
  if (!value) return customT(req.t)('custom:validation:divisionRequired')
  const allowed: readonly string[] = DIVISION_CATEGORIES[deliveryType]
  return allowed.includes(String(value)) || customT(req.t)('custom:validation:divisionCategoryMismatch')
}

const showDivision =(data: unknown) => usesDivision(deliveryTypeOf(data))
const showCourier = (data: unknown) => deliveryTypeOf(data) === 'courier'

/**
 * Адреси доставки клієнтів (В28): перевизначення колекції `addresses` плагіна ecommerce.
 * Поля плагіна (`addressFields`) не змінюються: ними й далі користуються транзакції плагіна.
 * Адреса Nova Post зберігає і ідентифікатори з API (`ref`), і текстовий знімок назв (Q4).
 */
export const AddressesCollection: CollectionOverride = ({ defaultCollection }) => ({
  ...defaultCollection,
  labels: collectionLabels('custom:collection:addresses:singular', 'custom:collection:addresses:plural'),
  access: {
    create: createAddresses,
    read: readOrUpdateAddresses,
    update: readOrUpdateAddresses,
    delete: deleteAddresses,
  },
  admin: {
    ...defaultCollection.admin,
    description: undefined,
    group: localized('custom:group:users'),
    hidden: hiddenUnlessAdminOrManager,
    useAsTitle: 'displayName',
    defaultColumns: ['displayName', 'customer', 'deliveryType', 'updatedAt'],
  },
  fields: [
    {
      name: 'customer',
      label: label('custom:field:customer'),
      type: 'relationship',
      relationTo: 'users',
      required: true,
      index: true,
      admin: { position: 'sidebar' },
    },
    {
      name: 'displayName',
      label: label('custom:field:address'),
      type: 'text',
      admin: { readOnly: true, hidden: true },
    },
    { name: 'label', label: label('custom:field:addressLabel'), type: 'text', maxLength: 50 },
    {
      type: 'row',
      fields: [
        { name: 'firstName', label: label('custom:field:name'), type: 'text', required: true, admin: { width: '33%' } },
        { name: 'lastName', label: label('custom:field:surname'), type: 'text', required: true, admin: { width: '33%' } },
        { name: 'phone', label: label('custom:field:phone'), type: 'text', required: true, admin: { width: '34%' } },
      ],
    },
    {
      type: 'row',
      fields: [
        {
          name: 'country',
          label: label('custom:field:country'),
          type: 'select',
          required: true,
          defaultValue: 'MD',
          options: [{ label: label('custom:option:countryMoldova'), value: 'MD' }],
          admin: { width: '50%' },
        },
        {
          name: 'deliveryType',
          label: label('custom:field:deliveryType'),
          type: 'select',
          required: true,
          options: [
            { label: label('custom:option:deliveryWarehouse'), value: 'warehouse' },
            { label: label('custom:option:deliveryPostomat'), value: 'postomat' },
            { label: label('custom:option:deliveryCourier'), value: 'courier' },
          ],
          admin: { width: '50%' },
        },
      ],
    },
    {
      name: 'settlement',
      label: label('custom:field:settlement'),
      type: 'group',
      fields: [
        {
          type: 'row',
          fields: [
            { name: 'name', label: label('custom:term:name'), type: 'text', required: true, admin: { width: '40%' } },
            { name: 'region', label: label('custom:field:region'), type: 'text', admin: { width: '30%' } },
            {
              name: 'ref',
              label: label('custom:field:novaPostId'),
              type: 'text',
              required: true,
              admin: { width: '30%', description: description('custom:desc:novaPostId') },
            },
          ],
        },
      ],
    },
    {
      name: 'division',
      label: label('custom:field:division'),
      type: 'group',
      admin: { condition: showDivision },
      fields: [
        {
          type: 'row',
          fields: [
            { name: 'name', label: label('custom:term:name'), type: 'text', validate: requiredForDivision, admin: { width: '40%' } },
            { name: 'number', label: label('custom:term:number'), type: 'text', admin: { width: '20%' } },
            {
              name: 'category',
              label: label('custom:field:divisionCategory'),
              type: 'select',
              options: [
                { label: label('custom:option:divisionPostBranch'), value: 'PostBranch' },
                { label: label('custom:option:divisionCargoBranch'), value: 'CargoBranch' },
                { label: label('custom:option:divisionPudo'), value: 'PUDO' },
                { label: label('custom:option:deliveryPostomat'), value: 'Postomat' },
              ],
              validate: divisionCategoryMatches,
              admin: { width: '20%' },
            },
            {
              name: 'ref',
              label: label('custom:field:novaPostId'),
              type: 'text',
              validate: requiredForDivision,
              admin: { width: '20%', description: description('custom:desc:novaPostId') },
            },
          ],
        },
        { name: 'address', label: label('custom:field:address'), type: 'text' },
      ],
    },
    {
      type: 'row',
      admin: { condition: showCourier },
      fields: [
        { name: 'street', label: label('custom:field:street'), type: 'text', validate: requiredForCourier, admin: { width: '40%' } },
        { name: 'house', label: label('custom:field:house'), type: 'text', validate: requiredForCourier, admin: { width: '20%' } },
        { name: 'apartment', label: label('custom:field:apartment'), type: 'text', admin: { width: '20%' } },
        { name: 'postalCode', label: label('custom:field:postalCode'), type: 'text', admin: { width: '20%' } },
      ],
    },
    {
      // Коли адресу востаннє взято в замовлення (N5). Пише лише система: з API поле ігнорується.
      name: 'lastUsedAt',
      label: label('custom:field:lastUsedAt'),
      type: 'date',
      index: true,
      access: { create: () => false, update: () => false },
      admin: { position: 'sidebar', readOnly: true, date: { pickerAppearance: 'dayAndTime' } },
    },
  ],
  endpoints: [getDefaultAddress],
  hooks: {
    beforeOperation: [guardSortFields],
    // Порядок важливий: ліміт рахується для клієнта, якого поставив assignAddressCustomer.
    beforeValidate: [assignAddressCustomer, enforceAddressLimit],
    beforeChange: [normalizeAddress],
  },
})
