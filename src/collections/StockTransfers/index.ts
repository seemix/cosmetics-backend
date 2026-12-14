import { type Access, APIError, type CollectionBeforeChangeHook, type CollectionConfig, type Field } from 'payload'

import { adminOrManager } from '@/access/adminOrManager'
import { hiddenUnlessAdminOrManager, isAdmin, isManager } from '@/access/isAdmin'
import { validateInteger } from '@/collections/Stock/shared'
import { collectionLabels, customT, label, localized } from '@/i18n'
import { documentLifecycle, type DocumentTransitionArgs } from '@/services/documents/documentLifecycle'
import { revert, transfer } from '@/services/stock/stockLedger.service'

type Relation = string | { id: string }
type LineData = { product: Relation; quantity: number }

const idOf = (value: Relation) => (typeof value === 'object' ? value.id : value)

/** В26: manager бачить лише створені ним переміщення. */
const readTransfers: Access = ({ req: { user } }) => {
  if (isAdmin(user)) return true
  if (isManager(user)) return { createdBy: { equals: user?.id } }
  return false
}

/** В26: manager змінює й видаляє лише свої чернетки; проводить і сторнує admin. */
const changeTransfers: Access = ({ req: { user } }) => {
  if (isAdmin(user)) return true
  if (isManager(user)) return { createdBy: { equals: user?.id }, status: { equals: 'draft' } }
  return false
}

const docRef = ({ id, data, originalDoc }: DocumentTransitionArgs) => ({
  collection: 'stock-transfers',
  id,
  number: String(data.number ?? originalDoc.number),
})

/** Проведення: умовно зі складу-джерела, на склад-приймач; `product-costs` не змінюється (розд. 3.2). */
const postTransfer = async (args: DocumentTransitionArgs) => {
  const { req, data, originalDoc, date } = args
  const lines = (data.lines ?? originalDoc.lines ?? []) as LineData[]

  await transfer(req, {
    doc: docRef(args),
    date,
    from: idOf((data.fromWarehouse ?? originalDoc.fromWarehouse) as Relation),
    to: idOf((data.toWarehouse ?? originalDoc.toWarehouse) as Relation),
    lines: lines.map((line) => ({ product: idOf(line.product), qty: line.quantity })),
  })
}

/** Сторно дзеркальне: умовно з приймача, назад на джерело. */
const reverseTransfer = async (args: DocumentTransitionArgs) => {
  const { req, id, date } = args

  const { docs: moves } = await req.payload.find({
    collection: 'stock-moves',
    where: {
      docCollection: { equals: 'stock-transfers' },
      docId: { equals: id },
      moveType: { in: ['transfer_out', 'transfer_in'] },
    },
    pagination: false,
    depth: 0,
    req,
  })

  await revert(req, { doc: docRef(args), date, moves })
}

/** Коментар із шапки документа показується внизу форми, після рядків. */
const isComment = (field: Field) => 'name' in field && field.name === 'comment'

/** У списку статус показується з кнопкою збірки переміщення. */
const withStatusCell = (field: Field): Field =>
  'name' in field && field.name === 'status' && field.type === 'select'
    ? {
        ...field,
        admin: {
          ...field.admin,
          components: { ...field.admin?.components, Cell: '@/collections/StockTransfers/components/StatusCell#TransferStatusCell' },
        },
      }
    : field

const lifecycle = documentLifecycle({
  prefix: 'TRF',
  counterKey: 'transferNumber',
  onPost: postTransfer,
  onReverse: reverseTransfer,
})

/**
 * Склади різні, рядки непорожні: перевіряється у чернетці й ще раз при проведенні.
 * Автор (`createdBy`) ставиться на create і далі не змінюється (В26).
 */
const validateTransfer: CollectionBeforeChangeHook = ({ data, originalDoc, operation, req }) => {
  data.createdBy =
    operation === 'create' ? (req.user?.id ?? null) : originalDoc?.createdBy ? idOf(originalDoc.createdBy) : null

  if ((originalDoc?.status ?? 'draft') !== 'draft') return data

  const from = data.fromWarehouse ?? originalDoc?.fromWarehouse
  const to = data.toWarehouse ?? originalDoc?.toWarehouse

  if (from && to && String(idOf(from)) === String(idOf(to))) {
    throw new APIError(customT(req.t)('custom:error:transferSameWarehouse'), 400, undefined, true)
  }

  return data
}

/** Переміщення між складами, див. docs/accounting/design.md, розд. 2.2, 3.2. */
export const StockTransfers: CollectionConfig = {
  slug: 'stock-transfers',
  labels: collectionLabels('custom:collection:stockTransfers:singular', 'custom:collection:stockTransfers:plural'),
  access: {
    read: readTransfers,
    create: adminOrManager,
    update: changeTransfers,
    delete: changeTransfers,
  },
  admin: {
    hidden: hiddenUnlessAdminOrManager,
    useAsTitle: 'number',
    defaultColumns: ['number', 'status', 'fromWarehouse', 'toWarehouse', 'postedAt', 'lines'],
    listSearchableFields: ['number'],
    group: localized('custom:group:stock'),
  },
  defaultSort: '-createdAt',
  indexes: [{ fields: ['status', 'postedAt'] }, { fields: ['createdBy', 'createdAt'] }],
  hooks: {
    beforeValidate: lifecycle.hooks.beforeValidate,
    beforeChange: [validateTransfer, ...lifecycle.hooks.beforeChange],
    beforeDelete: lifecycle.hooks.beforeDelete,
  },
  fields: [
    ...lifecycle.fields.filter((field) => !isComment(field)).map(withStatusCell),
    {
      type: 'row',
      fields: [
        {
          name: 'fromWarehouse',
          label: label('custom:field:fromWarehouse'),
          type: 'relationship',
          relationTo: 'warehouses',
          required: true,
          filterOptions: { isActive: { equals: true } },
        },
        {
          name: 'toWarehouse',
          label: label('custom:field:toWarehouse'),
          type: 'relationship',
          relationTo: 'warehouses',
          required: true,
          filterOptions: { isActive: { equals: true } },
        },
      ],
    },
    {
      name: 'lines',
      label: label('custom:field:lines'),
      type: 'array',
      required: true,
      minRows: 1,
      admin: { components: { Cell: '@/components/LinesCell#LinesCell' } },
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
                components: {
                  // Пошук як у швидкій продажі: доступний залишок складу-джерела видно вже у випадаючому списку.
                  Field: {
                    path: '@/components/ProductPicker#ProductPicker',
                    clientProps: { warehousePath: 'fromWarehouse' },
                  },
                },
              },
            },
            { name: 'quantity', label: label('custom:term:quantity'), type: 'number', required: true, min: 1, validate: validateInteger },
          ],
        },
      ],
    },
    ...lifecycle.fields.filter(isComment),
    {
      name: 'createdBy',
      label: label('custom:field:createdBy'),
      type: 'relationship',
      relationTo: 'users',
      // Ставить `validateTransfer`; за ним manager бачить свої переміщення (В26).
      admin: { readOnly: true, position: 'sidebar' },
    },
  ],
}
