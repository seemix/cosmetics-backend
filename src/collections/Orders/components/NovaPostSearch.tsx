'use client'

import { useTranslation } from '@payloadcms/ui'
import { useEffect, useId, useState } from 'react'

import { customT } from '@/i18n/labels'

import styles from './ShippingFromCustomer.module.css'

const DEBOUNCE_MS = 300

type Props<T> = {
  label: string
  /** Текст уже вибраного пункту; поле показує його, поки в ньому не почали шукати. */
  value: string
  /** Адреса запиту до довідника N4 або `null`, коли шукати ще рано. */
  url: (query: string) => string | null
  optionLabel: (item: T) => string
  onPick: (item: T) => void
  onClear: () => void
}

type State<T> = { status: 'idle' | 'loading' | 'failed' } | { status: 'done'; items: T[] }

/**
 * Поле вибору з довідника Nova Post (В28, N9): показує вибраний пункт, а введений текст шукає новий.
 * Без вибору (Esc, фокус поза полем) поле повертає вибраний пункт.
 */
export function NovaPostSearch<T extends { ref: string }>({ label, value, url, optionLabel, onPick, onClear }: Props<T>) {
  const { t } = useTranslation()
  const tc = customT(t)
  const id = useId()
  // `null` — поле не редагують і воно показує `value`.
  const [query, setQuery] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [state, setState] = useState<State<T>>({ status: 'idle' })

  const request = open ? url((query ?? '').trim()) : null

  useEffect(() => {
    if (!request) {
      setState({ status: 'idle' })
      return
    }

    const controller = new AbortController()
    setState({ status: 'loading' })
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(request, { credentials: 'same-origin', signal: controller.signal })
        if (!response.ok) throw new Error(String(response.status))
        const body = (await response.json()) as { items: T[] }
        setState({ status: 'done', items: body.items })
      } catch {
        if (!controller.signal.aborted) setState({ status: 'failed' })
      }
    }, DEBOUNCE_MS)

    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [request])

  const close = () => {
    setQuery(null)
    setOpen(false)
  }

  return (
    <div
      className={styles.search}
      // Список закривається, коли фокус виходить за межі поля й результатів.
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) close()
      }}
    >
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      <div className={styles.control}>
        <input
          autoComplete="off"
          className={styles.input}
          id={id}
          onChange={(event) => {
            setQuery(event.target.value)
            setOpen(true)
          }}
          onFocus={(event) => {
            // Виділений текст замінюється першим же символом пошуку.
            event.target.select()
            setOpen(true)
          }}
          onKeyDown={(event) => {
            // Enter у цьому полі не має зберігати замовлення.
            if (event.key === 'Enter') event.preventDefault()
            if (event.key === 'Escape') close()
          }}
          placeholder={tc('custom:addressPicker:placeholder')}
          type="text"
          value={query ?? value}
        />
        {value && (
          <button
            aria-label={tc('custom:addressPicker:clear')}
            className={styles.clear}
            onClick={() => {
              onClear()
              close()
            }}
            title={tc('custom:addressPicker:clear')}
            type="button"
          >
            ×
          </button>
        )}
      </div>

      {state.status === 'loading' && <p className={styles.muted}>{tc('custom:addressPicker:loading')}</p>}
      {state.status === 'failed' && <p className={styles.error}>{tc('custom:addressPicker:failed')}</p>}
      {state.status === 'done' && state.items.length === 0 && (
        <p className={styles.muted}>{tc('custom:addressPicker:empty')}</p>
      )}
      {state.status === 'done' && state.items.length > 0 && (
        <ul className={styles.results}>
          {state.items.map((item) => (
            <li key={item.ref}>
              <button
                className={styles.result}
                onClick={() => {
                  onPick(item)
                  close()
                }}
                type="button"
              >
                {optionLabel(item)}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
