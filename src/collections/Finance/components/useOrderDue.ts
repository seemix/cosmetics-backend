'use client'

import { useEffect, useState } from 'react'
import { useConfig } from '@payloadcms/ui'

import { carrierFeeBpOf } from '@/utilities/carrierFee'

export const idOfFormValue = (value: unknown): string | null => {
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  if (value && typeof value === 'object') {
    return idOfFormValue((value as { value?: unknown; id?: unknown }).value ?? (value as { id?: unknown }).id)
  }
  return null
}

/** Залишок до сплати замовлення й відсоток утримання перевізника. */
export type OrderDue = { dueBani: number; carrierFeeBp: number }

/**
 * Залишок до сплати замовлення для вікна надходження з `GET /api/orders/:id/accept-payment` (`dueBani`)
 * разом із відсотком «Доставка %» (`carrierFeeBp`); `null`, поки невідомий. Остаточно рахує сервер при проведенні.
 */
export const useOrderDue = (order: string | null): OrderDue | null => {
  const { config } = useConfig()
  const [due, setDue] = useState<OrderDue | null>(null)
  const apiRoute = config.routes.api

  useEffect(() => {
    setDue(null)
    if (!order) return
    const controller = new AbortController()

    const load = async () => {
      try {
        const response = await fetch(`${apiRoute}/orders/${order}/accept-payment`, {
          credentials: 'same-origin',
          signal: controller.signal,
        })
        if (!response.ok) return
        const body = (await response.json()) as { dueBani?: unknown; carrierFeeBp?: unknown }
        if (typeof body.dueBani === 'number') {
          setDue({ dueBani: body.dueBani, carrierFeeBp: carrierFeeBpOf(typeof body.carrierFeeBp === 'number' ? body.carrierFeeBp : null) })
        }
      } catch {
        // Залишок невідомий: вікно показує надходження як звичайне.
      }
    }
    void load()

    return () => controller.abort()
  }, [apiRoute, order])

  return due
}
