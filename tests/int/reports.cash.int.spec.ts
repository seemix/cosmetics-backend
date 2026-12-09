import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { cashReport } from '@/endpoints/reports/cash'
import config from '@/payload.config'

import { at, callReport, nonIntegerBani, randomDay, ReportScenario, shiftDay } from './helpers/reports'

let payload: Payload
let s: ReportScenario

const tag = `RCASH-${Date.now()}`
const day = randomDay()
const before = shiftDay(day, -1)
const after = shiftDay(day, 1)
let bank: string
let rent: string
let reversedId: string

const report = async (query: Record<string, string | number> = {}) => {
  const { status, body } = await callReport(payload, cashReport, { from: day, to: day, ...query })
  expect(status).toBe(200)
  return body
}

describe('звіт по касах', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    s = new ReportScenario(payload, tag)
    await s.setup()

    rent = await s.newCategory('rent')
    bank = await s.newAccount('bank')

    // До періоду: формує залишок на початок.
    s.setNow(at(before, 8))
    await s.fund(100_000)

    s.setNow(at(day, 9))
    await s.cash({ type: 'expense', category: rent, amountBani: 10_000 })
    s.setNow(at(day, 10))
    await s.cash({ type: 'transfer', toAccount: bank, amountBani: 30_000 })
    s.setNow(at(day, 11))
    reversedId = String((await s.cash({ type: 'expense', category: rent, amountBani: 999 })).id)
    await s.reverse('cash-operations', reversedId)
    // Чернетка грошей не рухає.
    await s.cash({ type: 'expense', category: rent, amountBani: 777 }, { post: false })

    // Після періоду: не враховується.
    s.setNow(at(after, 9))
    await s.cash({ type: 'expense', category: rent, amountBani: 5_000 })
  })

  afterAll(async () => {
    await s.cleanup()
  })

  it('залишок на початок, надходження, списання й залишок на кінець по касі', async () => {
    const main = await report({ account: s.account })

    expect(main.accounts).toEqual([
      {
        account: s.account,
        code: `${tag}-cash`,
        name: `${tag} cash`,
        openingBani: 100_000,
        inBani: 999,
        outBani: 40_999,
        closingBani: 60_000,
      },
    ])
    expect(main.totals).toEqual({ openingBani: 100_000, inBani: 999, outBani: 40_999, closingBani: 60_000 })
    expect((await report({ account: bank })).totals).toEqual({ openingBani: 0, inBani: 30_000, outBani: 0, closingBani: 30_000 })
    expect(nonIntegerBani(main)).toEqual([])
  })

  it('рухи періоду з типом операції та позначкою сторно, новіші першими', async () => {
    const body = await report({ account: s.account })

    expect(body.pagination).toEqual({ page: 1, limit: 50, total: 4 })
    expect(body.items.map((item: { deltaBani: number }) => item.deltaBani).sort((a: number, b: number) => a - b)).toEqual([
      -30_000, -10_000, -999, 999,
    ])
    expect(body.items.filter((item: { reversal: boolean }) => item.reversal)).toMatchObject([
      { docId: reversedId, deltaBani: 999, operationType: 'expense' },
    ])
    expect(body.items.at(-1)).toMatchObject({
      date: at(day, 9).toISOString(),
      account: { id: s.account, name: `${tag} cash` },
      deltaBani: -10_000,
      docCollection: 'cash-operations',
      operationType: 'expense',
    })
  })

  it('без фільтра містить обидві каси; пагінація не змінює підсумків', async () => {
    const body = await report({ limit: 1 })
    const own = body.accounts.filter((row: { account: string }) => [s.account, bank].includes(row.account))

    expect(own.map((row: { closingBani: number }) => row.closingBani).sort()).toEqual([30_000, 60_000])
    expect(body.items).toHaveLength(1)
  })
})
