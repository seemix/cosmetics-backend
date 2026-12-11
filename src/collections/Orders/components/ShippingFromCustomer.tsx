'use client'

import { useConfig, useForm, useFormFields, useTranslation } from '@payloadcms/ui'
import { useCallback, useEffect, useRef, useState } from 'react'

import { usesDivision } from '@/collections/Addresses/deliveryTypes'
import type { DivisionOption, SettlementOption } from '@/endpoints/novapost'
import { customT } from '@/i18n/labels'

import { NovaPostSearch } from './NovaPostSearch'
import { fromDivision, fromSavedAddress, fromSettlement, fromSnapshot, type FormValues } from './shippingFill'
import styles from './ShippingFromCustomer.module.css'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function getRelationshipID(value: unknown): string | null {
  if (typeof value === 'string' && value.length > 0) return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (isRecord(value)) return getRelationshipID(value.value ?? value.id ?? value._id)
  return null
}

const getJSON = async (url: string, signal?: AbortSignal): Promise<Record<string, unknown> | null> => {
  const res = await fetch(url, { credentials: 'same-origin', signal })
  if (!res.ok) return null
  const body: unknown = await res.json()
  return isRecord(body) ? body : null
}

type Customer = { id: string; user: Record<string, unknown>; addresses: Record<string, unknown>[] }

const CATEGORY_LABELS = {
  PostBranch: 'custom:option:divisionPostBranch',
  CargoBranch: 'custom:option:divisionCargoBranch',
  PUDO: 'custom:option:divisionPudo',
  Postomat: 'custom:option:deliveryPostomat',
} as const

/**
 * Помічник адреси доставки в групі `shippingAddress` (В28, N9):
 * - при зміні клієнта підставляє його адресу за замовчуванням (`GET /addresses/default?customer=`),
 *   а якщо її немає — дані акаунта;
 * - показує збережені адреси клієнта для швидкого вибору;
 * - для Nova Post (відділення й поштомат) шукає населений пункт і пункт видачі.
 * Лише заповнює поля форми: зберігає замовлення, як і раніше, кнопка «Зберегти».
 */
export const ShippingFromCustomer = () => {
  const { dispatchFields, setModified } = useForm()
  const { config } = useConfig()
  const { t } = useTranslation()
  const tc = customT(t)
  const api = config.routes.api

  const customerID = getRelationshipID(useFormFields(([fields]) => fields.customer?.value))
  const sourceID = getRelationshipID(useFormFields(([fields]) => fields.sourceAddress?.value))
  const deliveryMethod = useFormFields(([fields]) => fields['shippingAddress.deliveryMethod']?.value)
  const rawDeliveryType = useFormFields(([fields]) => fields['shippingAddress.deliveryType']?.value)
  // Пошук пункту Nova Post — лише коли вибрано Nova Post (Q21); тип іншого способу прихований і не діє.
  const deliveryType = deliveryMethod === 'novapost' ? rawDeliveryType : null
  const settlementRef = String(useFormFields(([fields]) => fields['shippingAddress.settlementRef']?.value) ?? '')

  const [customer, setCustomer] = useState<Customer | null>(null)
  // Клієнт, якому відповідає заповнена адреса: для відкритого замовлення нічого не перезаписується.
  const filledFor = useRef(customerID)

  const apply = useCallback(
    (values: FormValues) => {
      for (const [path, value] of Object.entries(values)) {
        dispatchFields({ type: 'UPDATE', path, value })
      }
    },
    [dispatchFields],
  )

  useEffect(() => {
    const changed = filledFor.current !== customerID
    // Адреса попереднього клієнта не має лишатися джерелом знімка, навіть якщо нову не вдасться отримати.
    if (changed) apply({ sourceAddress: null })
    setCustomer(null)
    if (!customerID) {
      filledFor.current = customerID
      return
    }

    const controller = new AbortController()
    const id = encodeURIComponent(customerID)

    async function load() {
      try {
        const [user, saved, fallback] = await Promise.all([
          getJSON(`${api}/users/${id}?depth=0`, controller.signal),
          getJSON(`${api}/addresses?where[customer][equals]=${id}&depth=0&limit=10`, controller.signal),
          changed ? getJSON(`${api}/addresses/default?customer=${id}`, controller.signal) : null,
        ])
        if (!user) return

        const addresses = Array.isArray(saved?.docs) ? saved.docs.filter(isRecord) : []
        setCustomer({ id: customerID as string, user, addresses })

        if (!changed) return
        filledFor.current = customerID
        const address = isRecord(fallback?.address) ? fallback.address : null
        apply(address && fallback?.addressId ? fromSavedAddress(address, user) : fromSnapshot(address, user))
      } catch {
        // Автозаповнення необов'язкове: за помилки адресу вводять вручну.
      }
    }

    void load()
    return () => controller.abort()
  }, [api, apply, customerID])

  /** Вибір користувача (на відміну від автозаповнення) сам робить форму зміненою. */
  const pick = (values: FormValues) => {
    apply(values)
    setModified(true)
  }

  const addresses = customer && customer.id === customerID ? customer.addresses : []

  if (addresses.length === 0 && !usesDivision(deliveryType)) return null

  return (
    <div className={styles.picker}>
      {customer && addresses.length > 0 && (
        <div>
          <div className="field-label">{tc('custom:addressPicker:saved')}</div>
          <div className={styles.chips}>
            {addresses.map((address) => (
              <button
                aria-pressed={String(address.id) === sourceID}
                className={styles.chip}
                key={String(address.id)}
                onClick={() => pick(fromSavedAddress(address, customer.user))}
                type="button"
              >
                {String(address.displayName || address.label || address.id)}
              </button>
            ))}
          </div>
        </div>
      )}

      {usesDivision(deliveryType) && (
        <>
          <NovaPostSearch<SettlementOption>
            label={tc('custom:addressPicker:settlement')}
            onPick={(settlement) => pick(fromSettlement(settlement))}
            optionLabel={(item) => [item.name, item.region].filter(Boolean).join(', ')}
            url={(q) => (q.length < 2 ? null : `${api}/novapost/settlements?${new URLSearchParams({ q })}`)}
          />
          {settlementRef && (
            <NovaPostSearch<DivisionOption>
              // Інше місто чи спосіб доставки — пошук починається заново.
              key={`${settlementRef}:${deliveryType}`}
              label={tc('custom:addressPicker:division')}
              onPick={(division) => pick(fromDivision(division, deliveryType))}
              optionLabel={(item) =>
                [tc(CATEGORY_LABELS[item.category]), item.name, item.number && `№${item.number}`, item.address]
                  .filter(Boolean)
                  .join(', ')
              }
              // Без тексту ендпоінт віддає перші пункти міста; один символ він не приймає.
              url={(q) =>
                q.length === 1
                  ? null
                  : `${api}/novapost/divisions?${new URLSearchParams({ settlementRef, type: deliveryType, q })}`
              }
            />
          )}
        </>
      )}
    </div>
  )
}
