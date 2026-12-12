'use client'

import { FieldError, FieldLabel, fieldBaseClass, useConfig, useField, useFormFields, useTranslation } from '@payloadcms/ui'
import { mergeFieldStyles } from '@payloadcms/ui/shared'
import type { RelationshipFieldClientComponent } from 'payload'
import { useCallback, useEffect, useId, useState, type KeyboardEvent } from 'react'

import type { QuickSaleProduct } from '@/collections/Orders/endpoints/quickSale'
import { StockAvailability } from '@/components/StockAvailability'
import { customT } from '@/i18n/labels'

import styles from './styles.module.css'

type Props = {
  /** Шлях поля складу в документі: `warehouse` у замовленні, закупці, коригуванні й початкових залишках, `fromWarehouse` у переміщенні. */
  warehousePath: string
  /** Масив власного резерву документа: його кількість додається до доступного, як у `StockAvailability`. */
  reservedPath?: string
  /** Документ приходу (закупка, початкові залишки): передається в `StockAvailability`. */
  incoming?: boolean
}

const SEARCH_DELAY_MS = 250

const idOf = (value: unknown): string | null => {
  if (typeof value === 'string') return value || null
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (value && typeof value === 'object') {
    const record = value as { id?: unknown; value?: unknown }
    const nested = record.value ?? record.id
    return nested && nested !== value ? idOf(nested) : null
  }
  return null
}

const productText = (product: Pick<QuickSaleProduct, 'title' | 'article'>) =>
  [product.title, product.article].filter(Boolean).join(' · ')

/**
 * Вибір товару рядка з пошуком за назвою чи артикулом, як у швидкій продажі: у випадаючому списку
 * видно доступний залишок (кількість − резерв + власний резерв документа) на обраному складі.
 * Без складу залишок у списку не показується. Пошук — `GET /api/orders/quick-sale/products`.
 */
export const ProductPicker: RelationshipFieldClientComponent = (props) => {
  const { field, path: pathFromProps, readOnly } = props
  const { warehousePath, reservedPath, incoming } = props as typeof props & Props
  const { required } = field
  const { config } = useConfig()
  const { t, i18n } = useTranslation()
  const tc = customT(t)
  const api = `${config.routes.api}/orders/quick-sale/products`
  const language = i18n?.language
  const locale = language === 'ru' || language === 'ro' ? language : undefined
  const inputId = useId()

  const validate = useCallback(
    (value: unknown) => (!required || idOf(value) ? true : t('validation:required')),
    [required, t],
  )
  const { disabled, path, setValue, showError, value } = useField<string>({ potentiallyStalePath: pathFromProps, validate })
  const productId = idOf(value)

  const warehouseId = useFormFields(([fields]) => idOf(fields[warehousePath]?.value))
  // Власний резерв документа на обраному складі за товарами; рядком, щоб не перемальовувати поле без змін.
  const ownReservedKey = useFormFields(([fields]) => {
    if (!reservedPath || !warehouseId) return ''
    const rows = Number(fields[reservedPath]?.value) || 0
    const parts: string[] = []
    for (let index = 0; index < rows; index++) {
      const row = `${reservedPath}.${index}`
      if (idOf(fields[`${row}.warehouse`]?.value) !== warehouseId) continue
      const product = idOf(fields[`${row}.product`]?.value)
      if (product) parts.push(`${product}:${Number(fields[`${row}.qty`]?.value) || 0}`)
    }
    return parts.join(',')
  })
  const ownReserved = (id: string) =>
    ownReservedKey
      .split(',')
      .filter((part) => part.startsWith(`${id}:`))
      .reduce((sum, part) => sum + Number(part.slice(id.length + 1)), 0)

  // `null` — поле не редагують і воно показує вибраний товар.
  const [query, setQuery] = useState<string | null>(null)
  const [results, setResults] = useState<QuickSaleProduct[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [highlight, setHighlight] = useState(0)
  const [selected, setSelected] = useState<QuickSaleProduct | null>(null)

  const params = useCallback(
    (extra: Record<string, string>) =>
      new URLSearchParams({ ...extra, ...(warehouseId ? { warehouse: warehouseId } : {}), ...(locale ? { locale } : {}) }).toString(),
    [warehouseId, locale],
  )

  // Назва вибраного товару (документ зберігає лише id).
  useEffect(() => {
    if (!productId) {
      setSelected(null)
      return
    }
    if (selected?.id === productId) return

    const controller = new AbortController()
    fetch(`${api}?${params({ ids: productId })}`, { credentials: 'include', cache: 'no-store', signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(String(response.status))
        const { docs } = (await response.json()) as { docs: QuickSaleProduct[] }
        setSelected(docs[0] ?? null)
      })
      .catch(() => undefined)
    return () => controller.abort()
  }, [api, params, productId, selected?.id])

  // Пошук із затримкою; відповідь застарілого запиту відкидається.
  const text = query?.trim() ?? ''
  useEffect(() => {
    if (!text) {
      setResults(null)
      setSearching(false)
      return
    }

    const controller = new AbortController()
    setSearching(true)
    const timer = setTimeout(() => {
      fetch(`${api}?${params({ q: text })}`, { credentials: 'include', cache: 'no-store', signal: controller.signal })
        .then(async (response) => {
          if (!response.ok) throw new Error(String(response.status))
          setResults(((await response.json()) as { docs: QuickSaleProduct[] }).docs)
          setHighlight(0)
          setSearching(false)
        })
        .catch((error: Error) => {
          if (error.name === 'AbortError') return
          setResults([])
          setSearching(false)
        })
    }, SEARCH_DELAY_MS)

    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [api, params, text])

  const close = () => {
    setQuery(null)
    setResults(null)
  }

  const pick = (product: QuickSaleProduct) => {
    setSelected(product)
    setValue(product.id)
    close()
  }

  const clear = () => {
    setSelected(null)
    setValue(null)
    close()
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const list = results ?? []
    if (event.key === 'ArrowDown' && list.length) {
      event.preventDefault()
      setHighlight((index) => (index + 1) % list.length)
    } else if (event.key === 'ArrowUp' && list.length) {
      event.preventDefault()
      setHighlight((index) => (index - 1 + list.length) % list.length)
    } else if (event.key === 'Enter') {
      // Enter у цьому полі не має зберігати документ; точний збіг артикулу (сканер) має перевагу.
      event.preventDefault()
      const exact = list.find((item) => item.article.toLowerCase() === text.toLowerCase())
      const picked = exact ?? list[highlight]
      if (picked) pick(picked)
    } else if (event.key === 'Escape') {
      close()
    }
  }

  const isReadOnly = Boolean(readOnly || disabled)
  const shown = selected && selected.id === productId ? productText(selected) : ''

  return (
    <div
      className={[fieldBaseClass, 'relationship', showError && 'error', isReadOnly && 'read-only'].filter(Boolean).join(' ')}
      style={mergeFieldStyles(field)}
    >
      {/* Мітку беремо за мовою браузера: для щойно доданого рядка масиву серверна мітка може прийти іншою мовою. */}
      <FieldLabel htmlFor={inputId} label={tc('custom:term:product')} path={path} required={required} />
      <div
        className={`${fieldBaseClass}__wrap ${styles.wrap}`}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) close()
        }}
      >
        <FieldError path={path} showError={showError} />
        <div className={styles.control}>
          <input
            id={inputId}
            className={styles.input}
            type="text"
            autoComplete="off"
            disabled={isReadOnly}
            value={query ?? shown}
            placeholder={tc('custom:quickSale:search')}
            onChange={(event) => setQuery(event.target.value)}
            onFocus={(event) => event.target.select()}
            onKeyDown={onKeyDown}
          />
          {productId && !isReadOnly && (
            <button type="button" className={styles.clear} onClick={clear} aria-label={tc('custom:addressPicker:clear')} title={tc('custom:addressPicker:clear')}>
              ×
            </button>
          )}
        </div>
        {text && (
          <ul className={styles.results} role="listbox">
            {searching && results === null && <li className={styles.muted}>{tc('custom:quickSale:searching')}</li>}
            {results?.length === 0 && <li className={styles.muted}>{tc('custom:quickSale:noResults')}</li>}
            {results?.map((item, index) => (
              <li
                key={item.id}
                role="option"
                aria-selected={index === highlight}
                className={styles.result}
                onMouseEnter={() => setHighlight(index)}
                onMouseDown={(event) => {
                  event.preventDefault()
                  pick(item)
                }}
              >
                <span>
                  {item.title} <span className={styles.muted}>{item.article}</span>
                </span>
                {warehouseId && (
                  <span className={styles.muted}>
                    {tc('custom:quickSale:available', { qty: String(item.available + ownReserved(item.id)) })}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      <StockAvailability {...({ ...props, warehousePath, reservedPath, incoming } as typeof props)} />
    </div>
  )
}
