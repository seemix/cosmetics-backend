import { describe, expect, it } from 'vitest'

import {
  FORBIDDEN_TRANSITION_ERRORS,
  FORBIDDEN_TRANSITION_STATUS,
  forbiddenTransition,
  isManagerTransition,
  MANAGER_TRANSITION_ERROR,
  MANAGER_TRANSITION_STATUS,
  MANAGER_TRANSITIONS,
} from '@/services/orders/orderTransitions'

const STATUSES = ['pending', 'backorder', 'shipped', 'cancelled'] as const

describe('forbiddenTransition', () => {
  it('той самий або відсутній статус переходом не є', () => {
    for (const status of STATUSES) {
      expect(forbiddenTransition(status, status, { posted: true })).toBeNull()
      expect(forbiddenTransition(status, status, { posted: false })).toBeNull()
    }
    expect(forbiddenTransition(undefined, 'shipped', { posted: false })).toBeNull()
    expect(forbiddenTransition('cancelled', null, { posted: false })).toBeNull()
    expect(forbiddenTransition('', 'pending', { posted: false })).toBeNull()
  })

  it('скасування кінцеве: з cancelled нікуди', () => {
    for (const to of ['pending', 'backorder', 'shipped']) {
      expect(forbiddenTransition('cancelled', to, { posted: false })).toBe('cancelledFinal')
      expect(forbiddenTransition('cancelled', to, { posted: true })).toBe('cancelledFinal')
    }
  })

  it('проведене shipped переходить лише в cancelled', () => {
    expect(forbiddenTransition('shipped', 'pending', { posted: true })).toBe('postedShippedOnlyToCancelled')
    expect(forbiddenTransition('shipped', 'backorder', { posted: true })).toBe('postedShippedOnlyToCancelled')
    expect(forbiddenTransition('shipped', 'cancelled', { posted: true })).toBeNull()
  })

  it('непроведене (історичне) shipped змінює статус', () => {
    for (const to of ['pending', 'backorder', 'cancelled']) {
      expect(forbiddenTransition('shipped', to, { posted: false })).toBeNull()
    }
  })

  it('backorder → shipped заборонено, решта переходів з backorder і pending дозволені', () => {
    expect(forbiddenTransition('backorder', 'shipped', { posted: false })).toBe('backorderNotShippable')
    expect(forbiddenTransition('backorder', 'pending', { posted: false })).toBeNull()
    expect(forbiddenTransition('backorder', 'cancelled', { posted: false })).toBeNull()
    for (const to of ['backorder', 'shipped', 'cancelled']) {
      expect(forbiddenTransition('pending', to, { posted: false })).toBeNull()
    }
  })

  it('кожна заборона має свій текст і код 409', () => {
    expect(FORBIDDEN_TRANSITION_ERRORS).toEqual({
      cancelledFinal: 'custom:error:cancelledOrderFinal',
      postedShippedOnlyToCancelled: 'custom:error:postedOrderStatus',
      backorderNotShippable: 'custom:error:backorderNotShippable',
    })
    expect(FORBIDDEN_TRANSITION_STATUS).toBe(409)
  })
})

describe('MANAGER_TRANSITIONS', () => {
  it('менеджеру дозволено лише pending → shipped, backorder → pending, pending → backorder', () => {
    const allowed = STATUSES.flatMap((from) =>
      STATUSES.filter((to) => to !== from && isManagerTransition(from, to)).map((to) => `${from}→${to}`),
    )
    expect(allowed.sort()).toEqual(['backorder→pending', 'pending→backorder', 'pending→shipped'])
    expect([...MANAGER_TRANSITIONS].sort()).toEqual(allowed)
  })

  it('скасування менеджеру недоступне', () => {
    for (const from of STATUSES) expect(isManagerTransition(from, 'cancelled')).toBe(false)
  })

  it('переходи менеджера не суперечать загальним заборонам', () => {
    for (const transition of MANAGER_TRANSITIONS) {
      const [from, to] = transition.split('→')
      expect(forbiddenTransition(from, to, { posted: false })).toBeNull()
    }
  })

  it('недозволений перехід менеджера: свій текст і код 403', () => {
    expect(MANAGER_TRANSITION_ERROR).toBe('custom:error:managerOrderTransition')
    expect(MANAGER_TRANSITION_STATUS).toBe(403)
  })
})
