import type { Where } from 'payload'
import { describe, expect, it } from 'vitest'

import {
  activeDatePreset,
  activeStatus,
  activeType,
  activeWarehouse,
  datePresetRanges,
  dateConditions,
  hasFieldConditions,
  replaceFieldConditions,
  shiftDay,
  statusConditions,
  typeConditions,
  warehouseConditions,
} from '@/collections/Orders/components/list/quickFilterWhere'
import { startOfDay } from '@/utilities/period'

const ranges = datePresetRanges('2026-11-22', startOfDay)

describe('швидкі фільтри списку замовлень', () => {
  it('межі пресетів дати — початки днів у поясі обліку', () => {
    // Кишинів у листопаді UTC+2: 00:00 22.11 = 22:00 21.11 UTC.
    expect(ranges.today).toEqual({ from: '2026-11-21T22:00:00.000Z' })
    expect(ranges.yesterday).toEqual({ from: '2026-11-20T22:00:00.000Z', to: '2026-11-21T22:00:00.000Z' })
    expect(ranges.last7.from).toBe('2026-11-15T22:00:00.000Z')
    expect(ranges.thisMonth.from).toBe('2026-10-31T22:00:00.000Z')
    expect(shiftDay('2026-03-01', -1)).toBe('2026-02-28')
  })

  it('статус замінює лише свою умову й лишає інші', () => {
    const start: Where = { or: [{ and: [{ total: { greater_than: 100 } }, { status: { equals: 'shipped' } }] }] }
    const next = replaceFieldConditions(start, 'status', statusConditions('pending'))

    expect(next).toEqual({ or: [{ and: [{ total: { greater_than: 100 } }, { status: { equals: 'pending' } }] }] })
    expect(activeStatus(next)).toBe('pending')
  })

  it('«Усі» знімає умову поля, порожній фільтр стає {}', () => {
    const withStatus = replaceFieldConditions(undefined, 'status', statusConditions('shipped'))
    expect(hasFieldConditions(withStatus, 'status')).toBe(true)

    const cleared = replaceFieldConditions(withStatus, 'status', [])
    expect(cleared).toEqual({})
    expect(hasFieldConditions(cleared, 'status')).toBe(false)
    expect(activeStatus(cleared)).toBeNull()
  })

  it('пресет дати розпізнається за межами, статус і дата поєднуються', () => {
    let where = replaceFieldConditions(undefined, 'createdAt', dateConditions(ranges.yesterday))
    where = replaceFieldConditions(where, 'status', statusConditions('shipped'))

    expect(activeDatePreset(where, ranges)).toBe('yesterday')
    expect(activeStatus(where)).toBe('shipped')

    where = replaceFieldConditions(where, 'createdAt', dateConditions(ranges.today))
    expect(activeDatePreset(where, ranges)).toBe('today')
    expect(activeStatus(where)).toBe('shipped')
  })

  it('довільна умова дати з фільтра не підсвічує пресет', () => {
    const where: Where = { or: [{ and: [{ createdAt: { greater_than_equal: '2020-01-01T00:00:00.000Z' } }] }] }

    expect(activeDatePreset(where, ranges)).toBeNull()
    expect(hasFieldConditions(where, 'createdAt')).toBe(true)
  })

  it('тип і склад поєднуються з іншими фільтрами й знімаються окремо', () => {
    let where = replaceFieldConditions(undefined, 'quickSale', typeConditions('regular'))
    where = replaceFieldConditions(where, 'warehouse', warehouseConditions('w1'))

    expect(where).toEqual({ or: [{ and: [{ quickSale: { not_equals: true } }, { warehouse: { equals: 'w1' } }] }] })
    expect(activeType(where)).toBe('regular')
    expect(activeWarehouse(where)).toBe('w1')

    where = replaceFieldConditions(where, 'quickSale', typeConditions('quick'))
    expect(activeType(where)).toBe('quick')
    expect(activeWarehouse(where)).toBe('w1')

    where = replaceFieldConditions(where, 'quickSale', [])
    expect(activeType(where)).toBeNull()
    expect(activeWarehouse(where)).toBe('w1')
  })

  it('тип розпізнається й зі значення-рядка з адреси сторінки', () => {
    expect(activeType({ or: [{ and: [{ quickSale: { equals: 'true' } }] }] })).toBe('quick')
    expect(activeType({ or: [{ and: [{ quickSale: { not_equals: 'true' } }] }] })).toBe('regular')
  })

  it('кожна група «АБО» отримує умову', () => {
    const where: Where = { or: [{ and: [{ total: { equals: 1 } }] }, { and: [{ total: { equals: 2 } }] }] }

    expect(replaceFieldConditions(where, 'status', statusConditions('shipped'))).toEqual({
      or: [
        { and: [{ total: { equals: 1 } }, { status: { equals: 'shipped' } }] },
        { and: [{ total: { equals: 2 } }, { status: { equals: 'shipped' } }] },
      ],
    })
  })
})
