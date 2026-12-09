import type { PayloadRequest } from 'payload'

import type { CashOperationType } from '@/services/finance/cashLedger.service'

import {
  accountingWarnings,
  aggregate,
  idOrNull,
  isoOrNull,
  loadByIds,
  model,
  type ObjectIdLike,
  type Paging,
  pagination,
  type Period,
  readSession,
  reportHeader,
  toObjectId,
} from './common'

/**
 * Каси за період: залишок на початок, надходження, списання й залишок на кінець по кожній касі та
 * журнал рухів. Джерело — лише `cash-moves`, тож сюди входять і перекази, і початкові залишки, а
 * сторно видно окремим рухом своєю датою.
 */

export type CashFilters = { account?: string }

type Sums = { openingBani: number; inBani: number; outBani: number; closingBani: number }

export type CashAccountRow = Sums & { account: string; code: string | null; name: string | null }

export type CashMoveItem = {
  id: string
  date: string | null
  account: { id: string; name: string | null } | null
  deltaBani: number
  docCollection: string | null
  docId: string | null
  docNumber: string | null
  operationType: CashOperationType | null
  reversal: boolean
}

export type CashReport = ReturnType<typeof reportHeader> & {
  totals: Sums
  accounts: CashAccountRow[]
  items: CashMoveItem[]
  pagination: ReturnType<typeof pagination>
  warnings: Awaited<ReturnType<typeof accountingWarnings>>
}

type GroupRow = { _id: ObjectIdLike; openingBani: number; inBani: number; outBani: number }
type MoveRow = {
  _id: ObjectIdLike
  date?: Date
  account?: ObjectIdLike | null
  deltaBani: number
  docCollection?: string
  docId?: string
  docNumber?: string
  reversalOf?: ObjectIdLike | null
}
type FacetRow = { items: MoveRow[]; count: Array<{ n: number }> }
type AccountDoc = { _id: ObjectIdLike; name?: string; code?: string; isActive?: boolean }
type OperationDoc = { _id: ObjectIdLike; type?: CashOperationType }

const OBJECT_ID = /^[0-9a-fA-F]{24}$/

export const getCashReport = async (
  req: PayloadRequest,
  period: Period,
  { account }: CashFilters,
  paging: Paging,
): Promise<CashReport> => {
  const session = await readSession(req)
  const byAccount = account ? { account: toObjectId(req, account) } : {}
  const inPeriod = { $gte: ['$date', period.start] }
  const sumIf = (condition: unknown, value: unknown) => ({ $sum: { $cond: [condition, value, 0] } })

  const groups = await aggregate<GroupRow>(
    req,
    'cash-moves',
    [
      { $match: { ...byAccount, date: { $lte: period.end } } },
      {
        $group: {
          _id: '$account',
          openingBani: sumIf({ $lt: ['$date', period.start] }, '$deltaBani'),
          inBani: sumIf({ $and: [inPeriod, { $gt: ['$deltaBani', 0] }] }, '$deltaBani'),
          outBani: sumIf({ $and: [inPeriod, { $lt: ['$deltaBani', 0] }] }, { $multiply: ['$deltaBani', -1] }),
        },
      },
    ],
    session,
  )

  // Послідовно: паралельні операції в одній сесії транзакції MongoDB не підтримує.
  const [facet] = await aggregate<FacetRow>(
    req,
    'cash-moves',
    [
      { $match: { ...byAccount, date: { $gte: period.start, $lte: period.end } } },
      {
        $facet: {
          items: [
            { $sort: { date: -1, _id: -1 } },
            { $skip: (paging.page - 1) * paging.limit },
            { $limit: paging.limit },
          ],
          count: [{ $count: 'n' }],
        },
      },
    ],
    session,
  )

  const accountDocs = (await model(req, 'cash-accounts')
    .collection.find(account ? { _id: toObjectId(req, account) } : {}, {
      session,
      projection: { name: 1, code: 1, isActive: 1 },
    })
    .toArray()) as unknown as AccountDoc[]
  const operationIds = facet.items
    .filter((row) => row.docCollection === 'cash-operations' && OBJECT_ID.test(row.docId ?? ''))
    .map((row) => toObjectId(req, row.docId!))
  const operations = await loadByIds<OperationDoc>(req, 'cash-operations', operationIds, { type: 1 }, session)
  const warnings = await accountingWarnings(req, period.start)

  const sums = new Map(groups.map((row) => [String(row._id), row]))
  const names = new Map(accountDocs.map((doc) => [String(doc._id), doc]))

  const accounts = accountDocs
    .map((doc): CashAccountRow => {
      const id = String(doc._id)
      const { openingBani = 0, inBani = 0, outBani = 0 } = sums.get(id) ?? {}

      return {
        account: id,
        code: doc.code ?? null,
        name: doc.name ?? null,
        openingBani,
        inBani,
        outBani,
        closingBani: openingBani + inBani - outBani,
      }
    })
    // Неактивна каса без грошей і руху лише засмічує звіт; обрану фільтром показуємо завжди.
    .filter((row) => account || names.get(row.account)?.isActive !== false || row.openingBani || row.inBani || row.outBani)
    .sort((a, b) => String(a.name ?? '').localeCompare(String(b.name ?? '')))

  const total = (field: keyof Sums) => accounts.reduce((sum, row) => sum + row[field], 0)
  const count = facet.count[0]?.n ?? 0

  const items = facet.items.map((row): CashMoveItem => {
    const accountId = idOrNull(row.account)

    return {
      id: String(row._id),
      date: isoOrNull(row.date),
      account: accountId ? { id: accountId, name: names.get(accountId)?.name ?? null } : null,
      deltaBani: row.deltaBani,
      docCollection: row.docCollection ?? null,
      docId: row.docId ?? null,
      docNumber: row.docNumber ?? null,
      operationType: operations.get(row.docId ?? '')?.type ?? null,
      reversal: Boolean(row.reversalOf),
    }
  })

  return {
    ...reportHeader(period),
    totals: {
      openingBani: total('openingBani'),
      inBani: total('inBani'),
      outBani: total('outBani'),
      closingBani: total('closingBani'),
    },
    accounts,
    items,
    pagination: pagination(paging, count),
    warnings,
  }
}
