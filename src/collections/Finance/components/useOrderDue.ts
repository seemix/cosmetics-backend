'use client'

import { useEffect, useState } from 'react'
import { useConfig } from '@payloadcms/ui'

export const idOfFormValue = (value: unknown): string | null => {
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  if (value && typeof value === 'object') {
    return idOfFormValue((value as { value?: unknown; id?: unknown }).value ?? (value as { id?: unknown }).id)
  }
  return null
}

/**
 * Залишок до сплати замовлення для вікна надходження з `GET /api/orders/:id/accept-payment` (`dueBani`);
 * `null`, поки невідомий. Остаточно його рахує сервер при проведенні.
 */
export const useOrderDue = (order: string | null): number | null => {
  const { config } = useConfig()
  const [dueBani, setDueBani] = useState<number | null>(null)
  const apiRoute = config.routes.api

  useEffect(() => {
    setDueBani(null)
    if (!order) return
    const controller = new AbortController()

    const load = async () => {
      try {
        const response = await fetch(`${apiRoute}/orders/${order}/accept-payment`, {
          credentials: 'same-origin',
          signal: controller.signal,
        })
        if (!response.ok) return
        const body = (await response.json()) as { dueBani?: unknown }
        if (typeof body.dueBani === 'number') setDueBani(body.dueBani)
      } catch {
        // Залишок невідомий: вікно показує надходження як звичайне.
      }
    }
    void load()

    return () => controller.abort()
  }, [apiRoute, order])

  return dueBani
}
