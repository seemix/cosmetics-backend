import { describe, expect, it } from 'vitest'

import {
  fromDivision,
  fromSavedAddress,
  fromSettlement,
  fromSnapshot,
  noDivision,
  noSettlement,
} from '@/collections/Orders/components/shippingFill'
import { normalizeShippingMethod } from '@/services/addresses/shippingSnapshot'

/** N9 (В28): які поля форма замовлення в адмінці заповнює адресою клієнта. */

const user = {
  name: 'Ion',
  surname: 'Popescu',
  phone: '+37360000001',
  email: 'ion@example.com',
  city: 'Bălți',
  street: 'str. Independenței 1',
}

describe('підстановка адреси в замовлення (N9)', () => {
  it('збережена адреса — знімок і sourceAddress', () => {
    const values = fromSavedAddress(
      {
        id: 'a1',
        firstName: 'Ana',
        lastName: 'Rusu',
        phone: '+37360000002',
        deliveryType: 'warehouse',
        settlement: { ref: '175133', name: 'Chișinău' },
        division: { ref: '1835000', number: '1', name: 'Oficiu nr.1', category: 'PostBranch' },
      },
      user,
    )

    expect(values).toMatchObject({
      sourceAddress: 'a1',
      'shippingAddress.name': 'Ana Rusu',
      'shippingAddress.email': 'ion@example.com',
      'shippingAddress.city': 'Chișinău',
      'shippingAddress.address': 'Oficiu nr.1, №1',
      'shippingAddress.divisionRef': '1835000',
      'shippingAddress.deliveryMethod': 'novapost',
      'shippingAddress.street': null,
    })
  })

  it('адреси немає — дані акаунта, поля Nova Post стираються', () => {
    expect(fromSnapshot(null, user)).toMatchObject({
      sourceAddress: null,
      'shippingAddress.name': 'Ion Popescu',
      'shippingAddress.phone': '+37360000001',
      'shippingAddress.city': 'Bălți',
      'shippingAddress.address': 'str. Independenței 1',
      'shippingAddress.deliveryType': null,
      'shippingAddress.divisionRef': null,
    })
  })

  it('знімок з останнього замовлення має перевагу над акаунтом', () => {
    expect(fromSnapshot({ name: 'Ana', city: 'Orhei', address: 'str. Vasile Lupu 2' }, user)).toMatchObject({
      'shippingAddress.name': 'Ana',
      'shippingAddress.phone': '+37360000001',
      'shippingAddress.city': 'Orhei',
      'shippingAddress.address': 'str. Vasile Lupu 2',
    })
  })

  it('знімок до Q21 отримує спосіб доставки з deliveryType', () => {
    expect(fromSnapshot({ deliveryType: 'warehouse', divisionRef: '1' }, user)).toMatchObject({
      'shippingAddress.deliveryMethod': 'novapost',
      'shippingAddress.deliveryType': 'warehouse',
      'shippingAddress.divisionRef': '1',
    })
    expect(fromSnapshot({ deliveryType: 'pickup', city: 'Orhei' }, user)).toMatchObject({
      'shippingAddress.deliveryMethod': 'pickup',
      'shippingAddress.deliveryType': null,
      'shippingAddress.city': 'Orhei',
    })
  })

  it('інший спосіб стирає поля Nova Post, домовленість у city/address лишається (Q21)', () => {
    expect(
      normalizeShippingMethod({ deliveryMethod: 'other', deliveryType: 'courier', street: 'X', address: 'таксі' }),
    ).toMatchObject({ deliveryMethod: 'other', deliveryType: null, street: null, address: 'таксі' })
    expect(normalizeShippingMethod({ name: 'Ana', city: 'Orhei' })).toEqual({ name: 'Ana', city: 'Orhei' })
  })

  it('нове місто стирає пункт видачі попереднього', () => {
    expect(fromSettlement({ ref: '2', name: 'Orhei', region: 'Orhei' })).toMatchObject({
      sourceAddress: null,
      'shippingAddress.city': 'Orhei',
      'shippingAddress.address': null,
      'shippingAddress.divisionRef': null,
    })
  })

  it('вибраний поштомат заповнює пункт і читабельну адресу', () => {
    const division = { ref: '7', number: '3001', name: 'Postomat', address: 'str. Unirii 5', category: 'Postomat' as const }

    expect(fromDivision(division, 'postomat')).toMatchObject({
      'shippingAddress.divisionRef': '7',
      'shippingAddress.divisionCategory': 'Postomat',
      'shippingAddress.address': 'Postomat, №3001, str. Unirii 5',
    })
  })

  it('очищене місто стирає і пункт видачі, очищений пункт — лише себе', () => {
    expect(noSettlement()).toMatchObject({
      sourceAddress: null,
      'shippingAddress.settlementRef': null,
      'shippingAddress.settlementName': null,
      'shippingAddress.city': null,
      'shippingAddress.address': null,
      'shippingAddress.divisionRef': null,
    })

    const cleared = noDivision()
    expect(cleared).toMatchObject({ 'shippingAddress.divisionRef': null, 'shippingAddress.address': null })
    expect(cleared).not.toHaveProperty(['shippingAddress.settlementRef'])
  })
})
