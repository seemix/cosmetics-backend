'use client'

import { toast, useAuth, useConfig, useTranslation } from '@payloadcms/ui'
import { usePathname, useRouter } from 'next/navigation'
import type { ReactNode } from 'react'
import { useEffect, useRef, useState } from 'react'

import { customT } from '@/i18n/labels'
import { ORDER_READ_EVENT } from '@/utilities/orderReadEvent'

import { playChime } from './playChime'
// Провайдер є на кожній сторінці адмінки, тому загальні стилі розмітки підключаються тут.
import '../adminLayout.css'

const POLL_INTERVAL_MS = 15_000

type UnreadOrder = { id: string; createdAt: string; orderNumber?: string | null }

/**
 * Стежить за новими замовленнями сайту на всіх сторінках адмінки (`admin.components.providers`):
 * подає звуковий сигнал, показує повідомлення, оновлює відкритий список замовлень
 * і виділяє в ньому непрочитані рядки, як непрочитані листи.
 */
export const NewOrderWatcher = ({ children }: { children: ReactNode }) => {
  const {
    config: {
      routes: { admin, api },
    },
  } = useConfig()
  const { user } = useAuth()
  const { t } = useTranslation()
  const router = useRouter()
  const pathname = usePathname()
  const [unreadIds, setUnreadIds] = useState<string[]>([])

  const roles = (user as { roles?: string[] | null } | null | undefined)?.roles
  const isStaff = Boolean(roles?.some((role) => role === 'admin' || role === 'manager'))

  const base = `${admin === '/' ? '' : admin}/collections/orders`

  /** Дата найновішого вже побаченого замовлення; `null`, поки не було першої відповіді. */
  const latestRef = useRef<string | null>(null)
  const audioRef = useRef<AudioContext | null>(null)

  // Браузер дозволяє звук лише після дії користувача на сторінці.
  useEffect(() => {
    const unlock = () => {
      audioRef.current ??= new AudioContext()
      if (audioRef.current.state === 'suspended') void audioRef.current.resume()
    }

    window.addEventListener('pointerdown', unlock)
    window.addEventListener('keydown', unlock)
    return () => {
      window.removeEventListener('pointerdown', unlock)
      window.removeEventListener('keydown', unlock)
    }
  }, [])

  useEffect(() => {
    if (!isStaff) return
    const controller = new AbortController()

    const poll = async () => {
      const response = await fetch(
        `${api}/orders?where[unread][equals]=true&sort=-createdAt&limit=100&depth=0&select[orderNumber]=true&select[createdAt]=true`,
        { credentials: 'include', signal: controller.signal },
      )
      if (!response.ok) return

      const { docs } = (await response.json()) as { docs: UnreadOrder[] }
      setUnreadIds(docs.map(({ id }) => id))

      const latest = latestRef.current
      const fresh = latest === null ? [] : docs.filter(({ createdAt }) => createdAt > latest)
      latestRef.current = docs[0] && docs[0].createdAt > (latest ?? '') ? docs[0].createdAt : (latest ?? '')

      if (fresh.length === 0) return

      if (audioRef.current?.state === 'running') playChime(audioRef.current)
      for (const order of fresh) {
        toast.info(customT(t)('custom:ordersList:newOrder', { number: order.orderNumber ?? '' }))
      }
      if (window.location.pathname === base) router.refresh()
    }

    // Мережевий збій не заважає: наступна спроба буде за інтервалом.
    const run = () => void poll().catch(() => {})

    run()
    const timer = window.setInterval(run, POLL_INTERVAL_MS)
    window.addEventListener(ORDER_READ_EVENT, run)

    return () => {
      controller.abort()
      window.clearInterval(timer)
      window.removeEventListener(ORDER_READ_EVENT, run)
    }
    // `pathname`: після переходу між сторінками виділення оновлюється одразу.
  }, [api, base, isStaff, pathname, router, t])

  // Рядки малює Payload, тож непрочитані виділяються стилем за посиланням на замовлення.
  const rows = unreadIds.map(
    (id) => `.collection-list--orders .table tbody tr:has(a[href^="${base}/${id}"])`,
  )
  const css = rows.length
    ? `${rows.map((row) => `${row} td, ${row} td :is(a, span, button)`).join(',\n')} { font-weight: 700; }
${rows.map((row) => `${row} td:first-child`).join(',\n')} { box-shadow: inset 3px 0 0 var(--theme-success-500); }`
    : ''

  return (
    <>
      {children}
      {css && <style>{css}</style>}
    </>
  )
}
