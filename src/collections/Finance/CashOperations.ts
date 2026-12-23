import { APIError, type Access, type CollectionBeforeChangeHook, type CollectionConfig, type Field, type PayloadRequest } from 'payload'

import { adminOrManager } from '@/access/adminOrManager'
import { hiddenUnlessAdminOrManager, isAdmin, isManager } from '@/access/isAdmin'
import { activeCashAccountsOnly } from '@/collections/Finance/CashAccounts'
import { postNewCashOperation } from '@/collections/Finance/endpoints/postCashOperation'
import { activeExpenseCategoriesOnly } from '@/collections/Finance/ExpenseCategories'
import { activeSuppliersOnly } from '@/collections/Suppliers'
import { validateRelationshipIgnoringAccess } from '@/fields/relationshipValidate'
import { moneyField } from '@/fields/money'
import { collectionLabels, customT, description, label, localized, type CustomTranslationsKeys } from '@/i18n'
import { documentLifecycle, type DocumentTransitionArgs } from '@/services/documents/documentLifecycle'
import {
  applyCashMoves,
  cashOperationLines,
  revertCashMoves,
  type CashOperationType,
} from '@/services/finance/cashLedger.service'
import {
  changeOrderPayment,
  depositToCustomer,
  refundCustomerAdvance,
  withdrawFromCustomer,
} from '@/services/finance/customerBalance.service'
import { assertCanAcceptPayment, getCarrierFeeBp, getOrderDueBani } from '@/services/finance/orderPayments.service'
import { changePayrollPaid } from '@/services/salary/payrollPayments.service'
import { carrierFeeBani } from '@/utilities/carrierFee'

type Relation = string | { id: string }

const idOf = (value: Relation | null | undefined) => (value && typeof value === 'object' ? value.id : (value ?? null))

const fail = (
  req: PayloadRequest,
  key: CustomTranslationsKeys,
  status = 400,
  variables?: Record<string, string>,
): never => {
  throw new APIError(customT(req.t)(key, variables), status, undefined, true)
}

/** Часовий пояс обліку: «майбутнє» для дати операції рахується за календарним днем магазину. */
const ACCOUNTING_TIME_ZONE = 'Europe/Chisinau'

const dayKey = (date: Date) => date.toLocaleDateString('en-CA', { timeZone: ACCOUNTING_TIME_ZONE })

/**
 * Дата операції не пізніше сьогоднішнього дня й пізніше `lockedUntil` (розд. 3.1).
 * Порівнюється календарний день: date-picker адмінки зберігає день без точного часу.
 */
const assertOperationDate = async (req: PayloadRequest, value: unknown) => {
  if (!value) return
  const date = new Date(String(value))

  if (dayKey(date) > dayKey(new Date())) fail(req, 'custom:error:operationDateFuture')

  const { lockedUntil } = await req.payload.findGlobal({ slug: 'accounting-settings', depth: 0, req })
  if (lockedUntil && date.getTime() <= new Date(lockedUntil).getTime()) {
    fail(req, 'custom:error:periodLocked', 409, { date: String(lockedUntil) })
  }
}

/** Поля, що стосуються лише свого типу операції; для інших типів очищаються. */
const FIELDS_BY_TYPE: Record<string, CashOperationType[]> = {
  toAccount: ['transfer'],
  supplier: ['supplier_payment'],
  purchase: ['supplier_payment'],
  category: ['expense'],
  manager: ['expense'],
  payroll: ['expense'],
  order: ['customer_receipt', 'customer_refund'],
  customer: ['customer_receipt', 'customer_refund'],
  remainder: ['customer_receipt'],
  remainderCategory: ['customer_receipt'],
  carrierFee: ['customer_receipt'],
  writeOffBani: ['customer_receipt'],
  feeFor: ['expense'],
}

/** Що зробити з залишком до сплати, коли надходження менше за нього (В29). */
const REMAINDER_MODES = ['credit', 'expense'] as const

/**
 * Ключ `req.context` зі значенням id надходження: лише з ним витрата отримує `feeFor` і сторнується.
 * Значення — id, а не прапорець: `req.context` спільний для вкладених викликів і лишається після них.
 */
const FEE_EXPENSE_CONTEXT = 'cashOperationFeeFor'

const feeContextOf = (req: PayloadRequest) => {
  const value = req.context?.[FEE_EXPENSE_CONTEXT]
  return typeof value === 'string' ? value : null
}

/** Розрахунки з покупцем (розд. 6.2, 6.4): надходження й повернення. */
const PAYMENT_TYPES = new Set<CashOperationType>(['customer_receipt', 'customer_refund'])

/** В19: типи, які manager створює й проводить сам (без статей зарплати). */
const MANAGER_TYPES = new Set<CashOperationType>(['expense', 'customer_receipt'])

/** В19: manager бачить лише створені ним операції. */
const readOperations: Access = ({ req: { user } }) => {
  if (isAdmin(user)) return true
  if (isManager(user)) return { createdBy: { equals: user?.id } }
  return false
}

/** В19: manager змінює й видаляє лише свої чернетки; проведене сторнує admin. */
const changeOperations: Access = ({ req: { user } }) => {
  if (isAdmin(user)) return true
  if (isManager(user)) return { createdBy: { equals: user?.id }, status: { equals: 'draft' } }
  return false
}

const docRef = ({ id, data, originalDoc }: DocumentTransitionArgs) => ({
  collection: 'cash-operations',
  id,
  number: String(data.number ?? originalDoc.number),
})

/**
 * Оплата покупця в транзакції проведення (розд. 6.4), `status` замовлення не змінюється (В6).
 * Клієнт: надходження йде на аванс і гасить борги (спершу вказане замовлення), повернення без
 * замовлення бере з авансу, з замовленням зменшує його оплату. Гостьове замовлення: оплата прямо
 * в замовлення. `direction = -1` для сторно. Не оплата покупця ⇒ нічого.
 */
const changePayment = async (args: DocumentTransitionArgs, direction: 1 | -1) => {
  const { req, data, originalDoc } = args
  const type = (data.type ?? originalDoc.type) as CashOperationType
  if (!PAYMENT_TYPES.has(type)) return

  const order = idOf((data.order ?? originalDoc.order) as Relation)
  const customer = idOf((data.customer ?? originalDoc.customer) as Relation)
  // Списаний залишок (В29) клієнт теж заплатив: перевізник утримав його з переказу.
  const writeOffBani = type === 'customer_receipt' ? Number(data.writeOffBani ?? originalDoc.writeOffBani ?? 0) : 0
  const amountBani = Number(data.amountBani ?? originalDoc.amountBani) + writeOffBani
  const move = {
    doc: docRef(args),
    // Проведення датується операцією, сторно своїм моментом, як і рухи каси.
    date: direction === 1 ? new Date(String(data.operationDate ?? originalDoc.operationDate)) : args.date,
  }
  const incoming = (type === 'customer_receipt') === (direction === 1)
  const kind = direction === 1 ? (type === 'customer_receipt' ? 'receipt' : 'refund') : 'reversal'

  if (type === 'customer_receipt' && direction === 1 && order) await assertCanAcceptPayment(req, String(order))

  if (!customer) {
    // Гостьове замовлення: валідація вимагає `order`, якщо клієнта немає.
    await changeOrderPayment(req, { ...move, order: String(order), customer: null, kind, deltaBani: incoming ? amountBani : -amountBani })
    return
  }

  if (incoming) {
    await depositToCustomer(req, { ...move, customer: String(customer), amountBani, kind, first: order ? String(order) : null })
  } else if (type === 'customer_receipt') {
    await withdrawFromCustomer(req, { ...move, customer: String(customer), amountBani })
  } else if (order) {
    await changeOrderPayment(req, { ...move, order: String(order), customer: String(customer), kind, deltaBani: -amountBani })
  } else {
    await refundCustomerAdvance(req, { ...move, customer: String(customer), amountBani })
  }
}

/**
 * Виплата зарплати за розрахунком (M4): `payroll.paidBani` атомарно в транзакції проведення.
 * Перевірки (проведений payroll, той самий менеджер, без переплати) стоять у фільтрі `$inc`.
 * Без `payroll` (аванс без розрахунку) нічого не змінюється. `direction = -1` для сторно.
 */
const changeSalaryPayment = async ({ req, data, originalDoc }: DocumentTransitionArgs, direction: 1 | -1) => {
  const value = (field: string) => (data[field] !== undefined ? data[field] : originalDoc[field]) as Relation | null
  const payroll = idOf(value('payroll'))
  if (!payroll) return

  const manager = idOf(value('manager'))
  await changePayrollPaid(req, {
    payroll: String(payroll),
    manager: manager ? String(manager) : null,
    deltaBani: direction * Number(data.amountBani ?? originalDoc.amountBani),
  })
}

/**
 * Галочка «Доставка %»: сума надходження — залишок до сплати замовлення мінус утримання перевізника
 * (`carrierFeeBani`, відсоток `carrierFeeBp` з налаштувань обліку), рахується в момент проведення;
 * утримання далі списує `writeOffBaniOf`.
 */
const applyCarrierFee = async ({ req, data, originalDoc }: DocumentTransitionArgs) => {
  const value = (field: string) => (data[field] ?? originalDoc[field]) as unknown
  const order = idOf(value('order') as Relation | null | undefined)
  if (value('type') !== 'customer_receipt' || value('carrierFee') !== true || !order) return

  const doc = await req.payload.findByID({ collection: 'orders', id: String(order), depth: 0, req })
  const { dueBani } = await getOrderDueBani(req, doc)
  const amountBani = dueBani - carrierFeeBani(dueBani, await getCarrierFeeBp(req))
  if (amountBani <= 0) fail(req, 'custom:error:paymentNothingDue', 409, { order: String(doc.orderNumber ?? order) })
  data.amountBani = amountBani
}

/**
 * Залишок, який надходження списує на витрати (В29): у режимі `expense` — залишок до сплати замовлення
 * (`getOrderDueBani`) мінус сума надходження, інакше 0. Рахується в момент проведення.
 */
const writeOffBaniOf = async ({ req, data, originalDoc }: DocumentTransitionArgs) => {
  const value = (field: string) => (data[field] ?? originalDoc[field]) as unknown
  const order = idOf(value('order') as Relation | null | undefined)
  if (value('type') !== 'customer_receipt' || value('remainder') !== 'expense' || !order) return 0

  const doc = await req.payload.findByID({ collection: 'orders', id: String(order), depth: 0, req })
  const { dueBani } = await getOrderDueBani(req, doc)
  return Math.max(dueBani - Number(value('amountBani')), 0)
}

/**
 * Списання залишку надходження (В29): витрата обраної статті (або статті доставки з налаштувань обліку)
 * тією ж датою й касою, створена й проведена в транзакції надходження й пов'язана з ним (`feeFor`).
 * Рухів каси вона не має: гроші в касу не надходили, їх утримав перевізник.
 */
const postWriteOff = async ({ req, id, data, originalDoc }: DocumentTransitionArgs, writeOffBani: number) => {
  const value = (field: string) => (data[field] ?? originalDoc[field]) as Relation | null | undefined
  let category = idOf(value('remainderCategory'))
  if (!category) {
    const { deliveryFeeCategory } = await req.payload.findGlobal({ slug: 'accounting-settings', depth: 0, req })
    category = idOf(deliveryFeeCategory as Relation | null | undefined)
  }
  if (!category) fail(req, 'custom:error:deliveryFeeCategoryMissing', 409)

  const number = String(data.number ?? originalDoc.number)
  const comment = (data.comment ?? originalDoc.comment) as string | null | undefined
  const context = { [FEE_EXPENSE_CONTEXT]: id }

  const expense = await req.payload.create({
    collection: 'cash-operations',
    data: {
      type: 'expense',
      status: 'draft',
      operationDate: String(value('operationDate')),
      account: String(idOf(value('account'))),
      amountBani: writeOffBani,
      category: String(category),
      feeFor: id,
      comment: comment ? `${number} · ${comment}` : number,
    },
    depth: 0,
    context,
    req,
  })
  await req.payload.update({ collection: 'cash-operations', id: expense.id, data: { status: 'posted' }, depth: 0, context, req })
}

/** Сторно надходження сторнує й витрату списання його залишку з тією ж причиною. */
const reverseWriteOff = async ({ req, id, data }: DocumentTransitionArgs) => {
  const { docs } = await req.payload.find({
    collection: 'cash-operations',
    where: { feeFor: { equals: id }, status: { equals: 'posted' } },
    pagination: false,
    depth: 0,
    req,
  })
  for (const expense of docs) {
    await req.payload.update({
      collection: 'cash-operations',
      id: expense.id,
      data: { status: 'reversed', reversalReason: String(data.reversalReason) },
      depth: 0,
      context: { [FEE_EXPENSE_CONTEXT]: id },
      req,
    })
  }
}

/**
 * Проведення: рухи `cash-moves` датою `operationDate` і умовний `$inc` балансу; переказ змінює
 * обидві каси або жодну; оплата покупця змінює аванс клієнта й `paidBani` замовлень (розд. 6.2, 6.4).
 * Оплата оновлюється першою: її помилка повідомляється раніше за нестачу в касі.
 */
const postOperation = async (args: DocumentTransitionArgs) => {
  const { req, data, originalDoc } = args
  const value = (field: string) => (data[field] ?? originalDoc[field]) as Relation | null | undefined

  // Залишок рахується до оплати: вона змінює `paidBani` замовлення.
  await applyCarrierFee(args)
  const writeOffBani = await writeOffBaniOf(args)
  data.writeOffBani = writeOffBani > 0 ? writeOffBani : null

  await changePayment(args, 1)
  await changeSalaryPayment(args, 1)
  // Витрата списання (`feeFor`) грошей з каси не бере.
  if (value('feeFor')) return
  await applyCashMoves(req, {
    doc: docRef(args),
    date: new Date(String(data.operationDate ?? originalDoc.operationDate)),
    lines: cashOperationLines({
      type: value('type') as unknown as CashOperationType,
      account: String(idOf(value('account'))),
      toAccount: idOf(value('toAccount')),
      amountBani: Number(data.amountBani ?? originalDoc.amountBani),
    }),
  })

  if (writeOffBani > 0) await postWriteOff(args, writeOffBani)
}

/**
 * Сторно: дзеркальні рухи датою сторно; якщо з каси-отримувача вже витрачено, помилка нестачі.
 * Оплата повертається назад: сторно надходження клієнта знімає суму з авансу, а решту з оплат
 * найновіших замовлень; сторно повернення клієнта знову зараховує суму на аванс. Гостьове
 * замовлення: сторно надходження вимагає `paidBani ≥ amount`, сторно повернення не дає переплати.
 */
const reverseOperation = async (args: DocumentTransitionArgs) => {
  const { req, id, date, originalDoc } = args

  // Витрату утримання сторнують лише разом з її надходженням.
  const feeFor = idOf(originalDoc.feeFor as Relation | null | undefined)
  if (feeFor && feeContextOf(req) !== String(feeFor)) {
    const receipt = await req.payload.findByID({ collection: 'cash-operations', id: String(feeFor), depth: 0, req })
    fail(req, 'custom:error:feeExpenseLinked', 409, { number: String(receipt.number ?? feeFor) })
  }

  // Спершу витрата: вона повертає гроші в касу, тож сторно надходження не впирається в нестачу.
  await reverseWriteOff(args)
  await changePayment(args, -1)
  await changeSalaryPayment(args, -1)

  const { docs: moves } = await req.payload.find({
    collection: 'cash-moves',
    where: { docCollection: { equals: 'cash-operations' }, docId: { equals: id } },
    pagination: false,
    depth: 0,
    req,
  })

  await revertCashMoves(req, { doc: docRef(args), date, moves })
}

const lifecycle = documentLifecycle({
  prefix: 'CSH',
  counterKey: 'cashNumber',
  dateField: { name: 'operationDate', label: label('custom:field:operationDate') },
  // Тип і статтю manager перевіряє `validateOperation`, що йде раніше.
  canPost: (req) => isManager(req.user),
  onPost: postOperation,
  onReverse: reverseOperation,
})

/**
 * Обов'язкові зв'язки за типом (розд. 2.4, 6.2): перевіряються в чернетці й ще раз при проведенні.
 * Автор (`createdBy`) ставиться на create і далі не змінюється. Для manager (В19) лише `MANAGER_TYPES`
 * і статті без `isSalary`; менеджер і розрахунок зарплати в його операції очищаються.
 */
const validateOperation: CollectionBeforeChangeHook = async ({ data, originalDoc, operation, req }) => {
  data.createdBy = operation === 'create' ? (req.user?.id ?? null) : (idOf(originalDoc?.createdBy) ?? null)
  // Зв'язок з надходженням ставить лише його проведення (`postWriteOff`).
  if (operation === 'create') {
    const feeFor = idOf(data.feeFor as Relation | null | undefined)
    data.feeFor = feeFor && feeContextOf(req) === String(feeFor) ? feeFor : null
  } else {
    data.feeFor = idOf(originalDoc?.feeFor as Relation | null | undefined) ?? null
  }

  if ((originalDoc?.status ?? 'draft') !== 'draft') return data

  const value = (field: string) => (data[field] !== undefined ? data[field] : originalDoc?.[field]) as Relation | null
  const type = (value('type') ?? 'expense') as unknown as CashOperationType
  const byManager = isManager(req.user)

  if (byManager && !MANAGER_TYPES.has(type)) fail(req, 'custom:error:managerCashOperationType', 403)

  await assertOperationDate(req, value('operationDate'))

  for (const [field, types] of Object.entries(FIELDS_BY_TYPE)) {
    if (!types.includes(type)) data[field] = null
  }

  if (type === 'transfer') {
    const toAccount = idOf(value('toAccount'))
    if (!toAccount) fail(req, 'custom:error:transferToAccountRequired')
    if (String(toAccount) === String(idOf(value('account')))) fail(req, 'custom:error:transferSameAccount')
  }

  if (type === 'supplier_payment' && !idOf(value('supplier'))) fail(req, 'custom:error:supplierPaymentSupplierRequired')

  if (PAYMENT_TYPES.has(type)) {
    const order = idOf(value('order'))

    if (order) {
      // З замовленням клієнт береться з нього; у гостьового замовлення порожній.
      const { customer } = await req.payload.findByID({ collection: 'orders', id: String(order), depth: 0, req })
      data.customer = idOf(customer)
    } else {
      // Без замовлення гроші йдуть на баланс клієнта, тож клієнт обов'язковий.
      data.customer = idOf(value('customer'))
      if (!data.customer) fail(req, 'custom:error:paymentCustomerRequired')
    }
  }

  if (type === 'customer_receipt') {
    // Списаний залишок ставить лише проведення (`writeOffBaniOf`).
    data.writeOffBani = null
    // «Доставка %» списує утримання перевізника на витрати; без галочки — вибір користувача.
    if ((value('carrierFee') as unknown) === true) data.remainder = 'expense'
    if (!REMAINDER_MODES.includes(value('remainder') as never)) data.remainder = 'credit'
    if (value('remainder') === 'expense' && !idOf(value('order'))) fail(req, 'custom:error:remainderNeedsOrder')
  }

  if (type === 'expense') {
    const category = idOf(value('category'))
    if (!category) fail(req, 'custom:error:expenseCategoryRequired')

    const { isSalary } = await req.payload.findByID({
      collection: 'expense-categories',
      id: String(category),
      depth: 0,
      req,
    })
    if (byManager) {
      if (isSalary) fail(req, 'custom:error:managerSalaryExpense', 403)
      data.manager = null
    }
    if (isSalary && !idOf(value('manager'))) fail(req, 'custom:error:salaryManagerRequired')
    // Розрахунок зарплати стосується лише статей зарплати.
    if (!isSalary) data.payroll = null
  }

  return data
}

const onlyFor = (type: CashOperationType) => (data: Record<string, unknown>) => data?.type === type
const onlyForPayments = (data: Record<string, unknown>) => PAYMENT_TYPES.has(data?.type as CashOperationType)

const isDateField = (field: Field) => 'name' in field && field.name === 'operationDate'
const dateField = lifecycle.fields.find(isDateField)!
const isReversalReason = (field: Field) => 'name' in field && field.name === 'reversalReason'
// Причина сторнування — після коментаря.
const headerRest = [
  ...lifecycle.fields.filter((field) => !isDateField(field) && !isReversalReason(field)),
  ...lifecycle.fields.filter(isReversalReason),
]

/**
 * Кожному полю в ряду — половина ширини. Без `width` Payload розмірює поле за вмістом,
 * і поле з довгим описом переноситься на наступний рядок.
 */
const halfWidthRows = (fields: Field[]): Field[] =>
  fields.map((field) =>
    field.type === 'row'
      ? { ...field, fields: field.fields.map((child) => ({ ...child, admin: { ...child.admin, width: '50%' } }) as Field) }
      : field,
  )

/** Пояснення полів форми — спливаючою підказкою біля мітки, а не текстом під полем. */
const withHints = (fields: Field[]): Field[] =>
  fields.map((field) => {
    if (field.type === 'row') return { ...field, fields: withHints(field.fields) }
    if (!field.admin || !('description' in field.admin)) return field

    const components = { ...field.admin.components, Description: '@/components/FieldHint/Description#FieldHintDescription' }
    return { ...field, admin: { ...field.admin, components } } as Field
  })

/** Касові операції: витрата, переказ, оплата постачальнику, надходження й повернення покупця; див. docs/accounting/design.md, розд. 2.4, 6.2, 6.4. */
export const CashOperations: CollectionConfig = {
  slug: 'cash-operations',
  labels: collectionLabels('custom:collection:cashOperations:singular', 'custom:collection:cashOperations:plural'),
  access: {
    read: readOperations,
    create: adminOrManager,
    update: changeOperations,
    delete: changeOperations,
  },
  admin: {
    hidden: hiddenUnlessAdminOrManager,
    useAsTitle: 'number',
    defaultColumns: ['number', 'status', 'type', 'account', 'amountBani', 'postedAt'],
    listSearchableFields: ['number'],
    group: localized('custom:group:finance'),
    components: {
      // «Зберегти і провести» — у панелі керування документом, безпосередньо перед «Зберегти».
      edit: {
        beforeDocumentControls: ['@/collections/Finance/components/PostCashOperationButton#PostCashOperationButton'],
      },
    },
  },
  endpoints: [postNewCashOperation],
  defaultSort: '-createdAt',
  indexes: [
    { fields: ['type', 'status', 'operationDate'] },
    { fields: ['order'] },
    { fields: ['manager', 'category'] },
    { fields: ['createdBy', 'createdAt'] },
  ],
  hooks: {
    beforeValidate: lifecycle.hooks.beforeValidate,
    // Спершу типові правила, потім статуси: проведення бачить очищені поля.
    beforeChange: [validateOperation, ...lifecycle.hooks.beforeChange],
    beforeDelete: lifecycle.hooks.beforeDelete,
  },
  fields: withHints(halfWidthRows([
    // Порядок форми: дата, клієнт, сума, тип, каса, далі решта; по два поля в ряд,
    // крім каси й замовлення — вони окремими рядками.
    {
      type: 'row',
      fields: [
        dateField,
        {
          name: 'customer',
          label: label('custom:field:customer'),
          type: 'relationship',
          relationTo: 'users',
          filterOptions: { roles: { in: ['customer'] } },
          validate: validateRelationshipIgnoringAccess,
          admin: {
            condition: onlyForPayments,
            description: description('custom:desc:paymentCustomer'),
            components: { Cell: '@/collections/Orders/components/list/CustomerNameCell#OrderCustomerNameCell' },
          },
        },
      ],
    },
    {
      type: 'row',
      fields: [
        moneyField({ name: 'amountBani', label: label('custom:term:amount'), required: true, min: 1 }),
        {
          name: 'type',
          label: label('custom:term:kind'),
          type: 'select',
          required: true,
          defaultValue: 'expense',
          options: [
            { label: label('custom:option:opExpense'), value: 'expense' },
            { label: label('custom:option:opTransfer'), value: 'transfer' },
            { label: label('custom:option:opSupplierPayment'), value: 'supplier_payment' },
            { label: label('custom:option:opCustomerReceipt'), value: 'customer_receipt' },
            { label: label('custom:option:opCustomerRefund'), value: 'customer_refund' },
          ],
          // Лише значення: результат іде в стан форми на клієнт, а `label` тут функція з `label()`, яку RSC не серіалізує.
          filterOptions: ({ options, req }) =>
            options
              .map((option) => (typeof option === 'string' ? option : option.value))
              .filter((value) => !isManager(req.user) || MANAGER_TYPES.has(value as CashOperationType)),
        },
      ],
    },
    {
      name: 'account',
      label: label('custom:term:cashAccount'),
      type: 'relationship',
      relationTo: 'cash-accounts',
      required: true,
      filterOptions: activeCashAccountsOnly,
    },
    {
      name: 'toAccount',
      label: label('custom:field:toAccount'),
      type: 'relationship',
      relationTo: 'cash-accounts',
      filterOptions: activeCashAccountsOnly,
      admin: { condition: onlyFor('transfer') },
    },
    {
      name: 'order',
      label: label('custom:field:order'),
      type: 'relationship',
      relationTo: 'orders',
      // Обраний клієнт звужує список до його замовлень; гостьові без клієнта.
      filterOptions: ({ data }) => (data?.customer ? { customer: { equals: idOf(data.customer as Relation) } } : true),
      admin: { condition: onlyForPayments, description: description('custom:desc:paymentOrder') },
    },
    {
      // Утримання перевізника (`CarrierFeeField`): сума — залишок мінус відсоток з налаштувань обліку, він — на витрати.
      name: 'carrierFee',
      label: label('custom:field:carrierFee'),
      type: 'checkbox',
      defaultValue: false,
      admin: {
        condition: (data) => data?.type === 'customer_receipt' && Boolean(data?.order) && data?.status === 'draft',
        components: { Field: '@/collections/Finance/components/CarrierFeeField#CarrierFeeField' },
      },
    },
    {
      // Показує вікно лише тоді, коли сума менша за залишок до сплати замовлення (`RemainderField`).
      name: 'remainder',
      label: label('custom:field:remainder'),
      type: 'select',
      defaultValue: 'credit',
      options: [
        { label: label('custom:option:remainderCredit'), value: 'credit' },
        { label: label('custom:option:remainderExpense'), value: 'expense' },
      ],
      admin: {
        condition: (data) => data?.type === 'customer_receipt' && Boolean(data?.order) && data?.status === 'draft',
        components: { Field: '@/collections/Finance/components/RemainderField#RemainderField' },
      },
    },
    {
      name: 'remainderCategory',
      label: label('custom:field:remainderCategory'),
      type: 'relationship',
      relationTo: 'expense-categories',
      filterOptions: { and: [activeExpenseCategoriesOnly, { isSalary: { not_equals: true } }] },
      admin: {
        condition: (data) => data?.type === 'customer_receipt' && data?.remainder === 'expense' && data?.status === 'draft',
        description: description('custom:desc:remainderCategory'),
      },
    },
    moneyField({
      name: 'writeOffBani',
      label: label('custom:field:writeOff'),
      admin: {
        readOnly: true,
        condition: (data) => data?.type === 'customer_receipt' && Number(data?.writeOffBani) > 0,
        description: description('custom:desc:writeOff'),
      },
    }),
    {
      type: 'row',
      fields: [
        {
          name: 'supplier',
          label: label('custom:term:supplier'),
          type: 'relationship',
          relationTo: 'suppliers',
          index: true,
          filterOptions: activeSuppliersOnly,
          admin: { condition: onlyFor('supplier_payment') },
        },
        {
          name: 'purchase',
          label: label('custom:field:purchase'),
          type: 'relationship',
          relationTo: 'purchases',
          filterOptions: ({ data }) => (data?.supplier ? { supplier: { equals: idOf(data.supplier) } } : true),
          admin: { condition: onlyFor('supplier_payment'), description: description('custom:desc:purchaseForReference') },
        },
      ],
    },
    {
      type: 'row',
      fields: [
        {
          name: 'category',
          label: label('custom:field:expenseCategory'),
          type: 'relationship',
          relationTo: 'expense-categories',
          // Статті зарплати manager не бачить і так (read), тут вони ховаються зі списку явно.
          filterOptions: ({ req }) =>
            isManager(req.user) ? { and: [activeExpenseCategoriesOnly, { isSalary: { not_equals: true } }] } : activeExpenseCategoriesOnly,
          admin: { condition: onlyFor('expense') },
        },
        {
          name: 'manager',
          label: label('custom:field:manager'),
          type: 'relationship',
          relationTo: 'users',
          filterOptions: { roles: { in: ['manager'] } },
          validate: validateRelationshipIgnoringAccess,
          admin: {
            condition: (data, _siblingData, { user }) => onlyFor('expense')(data) && !isManager(user),
            description: description('custom:desc:salaryCategory'),
          },
        },
      ],
    },
    {
      name: 'payroll',
      label: label('custom:term:payroll'),
      type: 'relationship',
      relationTo: 'payrolls',
      // Лише проведені розрахунки менеджера операції; сервер перевіряє те саме при проведенні.
      filterOptions: ({ data }) => ({
        status: { equals: 'posted' },
        ...(data?.manager ? { manager: { equals: idOf(data.manager as Relation) } } : {}),
      }),
      admin: {
        // Стаття у формі відома лише за id, тож поле видно, коли обрано менеджера (зарплата);
        // для статті без isSalary сервер очищає його.
        condition: (data) => data?.type === 'expense' && Boolean(data?.manager),
        description: description('custom:desc:salaryPayroll'),
      },
    },
    {
      name: 'feeFor',
      label: label('custom:field:feeFor'),
      type: 'relationship',
      relationTo: 'cash-operations',
      index: true,
      // Ставить проведення надходження з утриманням (`postWriteOff`).
      admin: { readOnly: true, condition: (data) => Boolean(data?.feeFor) },
    },
    ...headerRest,
    {
      name: 'createdBy',
      label: label('custom:field:createdBy'),
      type: 'relationship',
      relationTo: 'users',
      // Ставить `validateOperation`; за ним manager бачить свої операції (В19).
      admin: { readOnly: true, position: 'sidebar' },
    },
  ])),
}
