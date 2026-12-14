import type { ArrayFieldValidation, GlobalConfig, NumberFieldSingleValidation, TextFieldSingleValidation } from 'payload'

import { adminOnly } from '@/access/adminOnly'
import { hiddenUnlessAdmin } from '@/access/isAdmin'
import { collectionLabels, customT, description, label, localized } from '@/i18n'
import { IDNO_PATTERN, IDNP_PATTERN, MAX_SENDER_DIVISIONS, toMoldovaPhone } from '@/services/novapost/shipments'

const validatePhone: TextFieldSingleValidation = (value, { req }) =>
  !value || toMoldovaPhone(value) !== null || customT(req.t)('custom:validation:phoneMd')

const validateIdnp: TextFieldSingleValidation = (value, { req }) =>
  !value || IDNP_PATTERN.test(value.trim()) || customT(req.t)('custom:validation:idnp')

const validateIdno: TextFieldSingleValidation = (value, { req }) =>
  !value || IDNO_PATTERN.test(value.trim()) || customT(req.t)('custom:validation:idno')

/**
 * Не більше `MAX_SENDER_DIVISIONS` відділень (власний `validate` заміняє вбудовану перевірку `maxRows`)
 * і лише одне типове; якщо не позначено жодного, типове — перше.
 */
const validateDivisions: ArrayFieldValidation = (value, { req }) => {
  const rows = Array.isArray(value) ? (value as Array<{ isDefault?: boolean | null }>) : []
  if (rows.length > MAX_SENDER_DIVISIONS) {
    return req.t('validation:requiresNoMoreThan', { count: MAX_SENDER_DIVISIONS, label: req.t('general:rows') })
  }
  return rows.filter((row) => row?.isDefault).length <= 1 || customT(req.t)('custom:validation:oneDefaultDivision')
}

const positive: NumberFieldSingleValidation = (value, { req }) =>
  value === null || value === undefined || (typeof value === 'number' && value > 0) || customT(req.t)('custom:validation:positive')

/**
 * Налаштування доставки (В28, N10): відправник декларацій Nova Post, отримувач накладеного платежу
 * й типові параметри посилки для вікна «Створити декларацію». Редагує лише admin; ендпоінт створення
 * декларації читає глобал системно, тож manager створює декларації, не бачачи налаштувань.
 */
export const DeliverySettings: GlobalConfig = {
  slug: 'delivery-settings',
  label: label('custom:global:deliverySettings'),
  access: {
    read: adminOnly,
    update: adminOnly,
  },
  admin: {
    hidden: hiddenUnlessAdmin,
    group: localized('custom:group:ecommerce'),
  },
  fields: [
    {
      name: 'sender',
      label: label('custom:field:shipmentSender'),
      type: 'group',
      admin: { description: description('custom:desc:shipmentSender') },
      fields: [
        {
          type: 'row',
          fields: [
            { name: 'name', label: label('custom:field:senderName'), type: 'text', admin: { width: '50%' } },
            {
              name: 'phone',
              label: label('custom:field:phone'),
              type: 'text',
              validate: validatePhone,
              admin: { width: '50%', description: description('custom:desc:phoneMd') },
            },
          ],
        },
        {
          name: 'companyTin',
          label: label('custom:field:taxId'),
          type: 'text',
          validate: validateIdno,
          admin: { width: '50%', description: description('custom:desc:senderCompanyTin') },
        },
        {
          // Відділення, де здаються посилки: до трьох, одне — типове для вікна «Створити декларацію».
          name: 'divisions',
          label: label('custom:field:senderDivisions'),
          labels: collectionLabels('custom:field:senderDivision', 'custom:field:senderDivisions'),
          type: 'array',
          maxRows: MAX_SENDER_DIVISIONS,
          validate: validateDivisions,
          admin: {
            description: description('custom:desc:senderDivisions'),
            components: { RowLabel: '@/globals/components/SenderDivisionRowLabel#SenderDivisionRowLabel' },
          },
          fields: [
            {
              // Пошук міста й відділення в довіднику N4 заповнює приховані групи нижче й показує вибране.
              name: 'divisionPicker',
              type: 'ui',
              admin: { components: { Field: '@/globals/components/SenderDivisionPicker#SenderDivisionPicker' } },
            },
            {
              name: 'settlement',
              label: label('custom:field:settlement'),
              type: 'group',
              admin: { hidden: true },
              fields: [
                { name: 'name', label: label('custom:term:name'), type: 'text' },
                { name: 'ref', label: label('custom:field:novaPostId'), type: 'text' },
              ],
            },
            {
              name: 'division',
              label: label('custom:field:division'),
              type: 'group',
              admin: { hidden: true },
              fields: [
                { name: 'name', label: label('custom:term:name'), type: 'text' },
                { name: 'number', label: label('custom:term:number'), type: 'text' },
                { name: 'ref', label: label('custom:field:novaPostId'), type: 'text' },
              ],
            },
            {
              name: 'isDefault',
              label: label('custom:field:defaultDivision'),
              type: 'checkbox',
              defaultValue: false,
            },
          ],
        },
      ],
    },
    {
      name: 'cod',
      label: label('custom:field:codPayee'),
      type: 'group',
      admin: { description: description('custom:desc:codPayee') },
      fields: [
        {
          type: 'row',
          fields: [
            { name: 'firstName', label: label('custom:term:name'), type: 'text', admin: { width: '50%' } },
            { name: 'lastName', label: label('custom:field:surname'), type: 'text', admin: { width: '50%' } },
          ],
        },
        {
          type: 'row',
          fields: [
            {
              name: 'phone',
              label: label('custom:field:phone'),
              type: 'text',
              validate: validatePhone,
              admin: { width: '33%', description: description('custom:desc:phoneMd') },
            },
            { name: 'email', label: label('custom:field:email'), type: 'email', admin: { width: '33%' } },
            { name: 'taxPayerId', label: label('custom:field:idnp'), type: 'text', validate: validateIdnp, admin: { width: '34%' } },
          ],
        },
        {
          name: 'commissionPayer',
          label: label('custom:field:codCommissionPayer'),
          type: 'select',
          defaultValue: 'Recipient',
          options: [
            { label: label('custom:option:payerRecipient'), value: 'Recipient' },
            { label: label('custom:option:payerSender'), value: 'Sender' },
          ],
        },
      ],
    },
    {
      name: 'parcel',
      label: label('custom:field:parcelDefaults'),
      type: 'group',
      admin: { description: description('custom:desc:parcelDefaults') },
      fields: [
        {
          name: 'description',
          label: label('custom:field:parcelDescription'),
          type: 'text',
          defaultValue: 'Cosmetice',
        },
        {
          type: 'row',
          fields: [
            { name: 'weightKg', label: label('custom:field:weightKg'), type: 'number', defaultValue: 1, validate: positive, admin: { width: '25%' } },
            { name: 'lengthCm', label: label('custom:field:lengthCm'), type: 'number', defaultValue: 30, validate: positive, admin: { width: '25%' } },
            { name: 'widthCm', label: label('custom:field:widthCm'), type: 'number', defaultValue: 20, validate: positive, admin: { width: '25%' } },
            { name: 'heightCm', label: label('custom:field:heightCm'), type: 'number', defaultValue: 10, validate: positive, admin: { width: '25%' } },
          ],
        },
      ],
    },
  ],
}
