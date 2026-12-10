'use client'

import { useConfig, useDocumentEvents } from '@payloadcms/ui'
import { usePathname } from 'next/navigation'
import { useEffect, useState } from 'react'

/** Які документи вважаються непроведеними; скасовані й сторновані не рахуються. */
const COUNTERS = [
  { slug: 'orders', query: 'where[status][in]=pending,backorder' },
  { slug: 'stock-transfers', query: 'where[status][equals]=draft' },
]

/**
 * « (N)» після назв «Замовлення» й «Переміщення запасів» у бічному меню (`admin.components.afterNavLinks`).
 * Пункти малює плагін сайдбара, тож число дописується стилем. Рахує REST із правами користувача:
 * manager бачить кількість лише своїх переміщень (В26).
 */
export const NavDraftCounts = () => {
  const {
    config: {
      routes: { admin, api },
    },
  } = useConfig()
  const pathname = usePathname()
  const { mostRecentUpdate } = useDocumentEvents()
  const [counts, setCounts] = useState<Record<string, number>>({})

  // Перераховуємо після переходу між сторінками та збереження документа.
  useEffect(() => {
    const controller = new AbortController()

    const load = async ({ slug, query }: (typeof COUNTERS)[number]) => {
      const response = await fetch(`${api}/${slug}/count?${query}`, {
        credentials: 'include',
        signal: controller.signal,
      })
      const body = response.ok ? ((await response.json()) as { totalDocs?: number }) : {}

      return [slug, body.totalDocs ?? 0] as const
    }

    Promise.all(COUNTERS.map(load))
      .then((entries) => setCounts(Object.fromEntries(entries)))
      // Лічильник допоміжний: при помилці чи скасованому запиті меню лишається як є.
      .catch(() => {})

    return () => controller.abort()
  }, [api, pathname, mostRecentUpdate])

  const base = `${admin === '/' ? '' : admin}/collections`
  const css = COUNTERS.filter(({ slug }) => counts[slug])
    .map(
      ({ slug }) =>
        `#nav-${slug} .nav__link-label::after, a[href="${base}/${slug}"] .nav__link-label::after { content: " (${counts[slug]})"; }`,
    )
    .join('\n')

  return css ? <style>{css}</style> : null
}
