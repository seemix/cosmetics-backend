'use client'

import { Button, toast, useStepNav, useTranslation } from '@payloadcms/ui'
import { formatAdminURL } from 'payload/shared'
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react'

import type { QuickSaleBody, QuickSaleConfig, QuickSaleProduct } from '@/collections/Orders/endpoints/quickSale'
import { customT } from '@/i18n/labels'
import type { PriceType } from '@/services/price.service'
import { formatMDL, toBani } from '@/utilities/money'

import './styles.css'

type Line = QuickSaleProduct & { quantity: number }

type Props = { adminRoute: string; apiRoute: string }

type DiscountUnit = 'mdl' | 'percent'

const SEARCH_DELAY_MS = 250

const lineBani = (line: Pick<Line, 'price' | 'quantity'>) => toBani(line.price) * line.quantity

const toBaniOrNull = (value: string): number | null => {
  try {
    return toBani(value)
  } catch {
    return null
  }
}

/** Текст помилки з відповіді Payload: `message` або перша з `errors`. */
/** Знижка в банях за введеним значенням і одиницею; `null` — неправильне значення (порожнє — нуль). */
const discountToBani = (value: string, unit: DiscountUnit, subtotalBani: number): number | null => {
  if (!value.trim()) return 0
  const amount = toBaniOrNull(value)
  if (amount === null || amount < 0) return null
  if (unit === 'mdl') return amount
  // `amount` — відсотки × 100: 12.5 % → 1250.
  if (amount > 100 * 100) return null
  return Math.round((subtotalBani * amount) / (100 * 100))
}

const errorMessage = (body: unknown): string | undefined => {
  const { message, errors } = (body ?? {}) as { message?: unknown; errors?: Array<{ message?: unknown }> }
  if (typeof message === 'string' && message) return message
  const first = Array.isArray(errors) ? errors[0]?.message : undefined
  return typeof first === 'string' ? first : undefined
}

/**
 * Сторінка «Швидка продажа»: пошук товару за назвою чи артикулом (Enter додає підсвічений, сканер
 * штрихкоду з Enter теж підходить), кількість, тип цін і каса. «Продати» проводить замовлення без
 * клієнта на склад з налаштувань з повною оплатою в обрану касу (`POST /api/orders/quick-sale`).
 * Знижка на весь продаж у MDL або відсотках (сервер отримує суму); має бути меншою за суму продажу.
 * «Отримано» лише для розрахунку решти: в касу проводиться сума продажу.
 * Суми тут лише попередні: ціни й залишки остаточно перевіряє сервер.
 */
export const QuickSaleView = ({ adminRoute, apiRoute }: Props) => {
  const { t } = useTranslation()
  const tc = customT(t)
  const api = `${apiRoute}/orders/quick-sale`

  const [config, setConfig] = useState<QuickSaleConfig | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [priceType, setPriceType] = useState<PriceType>('retail')
  const [account, setAccount] = useState('')
  const [warehouse, setWarehouse] = useState('')
  const [lines, setLines] = useState<Line[]>([])
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<QuickSaleProduct[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [highlight, setHighlight] = useState(0)
  const [selling, setSelling] = useState(false)
  const [received, setReceived] = useState('')
  const [discount, setDiscount] = useState('')
  const [discountUnit, setDiscountUnit] = useState<DiscountUnit>('mdl')
  const [lastSale, setLastSale] = useState<{ id: string; number: string } | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const { setStepNav } = useStepNav()

  // Список колекції замінено власною сторінкою, тож крихти не задає ніхто й у них лишається попередня
  // сторінка (наприклад, «Не знайдено»).
  useEffect(() => {
    setStepNav([{ label: customT(t)('custom:quickSale:title') }])
  }, [setStepNav, t])

  useEffect(() => {
    fetch(api, { credentials: 'include', cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error(String(response.status))
        const body = (await response.json()) as QuickSaleConfig
        setConfig(body)
        setPriceType(body.priceType)
        setWarehouse(body.warehouse ?? '')
        setAccount((body.accounts.find((item) => item.kind === 'cash') ?? body.accounts[0])?.id ?? '')
      })
      .catch(() => setLoadFailed(true))
  }, [api])

  // Пошук із затримкою; відповідь застарілого запиту відкидається.
  useEffect(() => {
    const text = query.trim()
    if (!text) {
      setResults(null)
      setSearching(false)
      return
    }

    const controller = new AbortController()
    setSearching(true)
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ q: text, priceType, ...(warehouse ? { warehouse } : {}) })
      fetch(`${api}/products?${params.toString()}`, { credentials: 'include', cache: 'no-store', signal: controller.signal })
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
  }, [api, query, priceType, warehouse])

  const add = useCallback((product: QuickSaleProduct) => {
    setLines((current) => {
      const existing = current.find((line) => line.id === product.id)
      if (existing) return current.map((line) => (line.id === product.id ? { ...line, quantity: line.quantity + 1 } : line))
      return [...current, { ...product, quantity: 1 }]
    })
    setQuery('')
    setResults(null)
    searchRef.current?.focus()
  }, [])

  const setQuantity = (id: string, value: string) => {
    const quantity = Math.max(1, Math.floor(Number(value) || 1))
    setLines((current) => current.map((line) => (line.id === id ? { ...line, quantity } : line)))
  }

  const remove = (id: string) => setLines((current) => current.filter((line) => line.id !== id))

  /** Зміна типу цін чи складу: ціни й залишки рядків кошика перечитуються з сервера. */
  const refreshLines = async (next: { priceType: PriceType; warehouse: string }) => {
    if (lines.length === 0) return
    try {
      const params = new URLSearchParams({
        ids: lines.map((line) => line.id).join(','),
        priceType: next.priceType,
        ...(next.warehouse ? { warehouse: next.warehouse } : {}),
      })
      const response = await fetch(`${api}/products?${params.toString()}`, { credentials: 'include', cache: 'no-store' })
      if (!response.ok) throw new Error(String(response.status))
      const { docs } = (await response.json()) as { docs: QuickSaleProduct[] }
      const byId = new Map(docs.map((doc) => [doc.id, doc]))
      setLines((current) => current.map((line) => ({ ...line, ...byId.get(line.id), quantity: line.quantity })))
    } catch {
      toast.error(tc('custom:quickSale:loadFailed'))
    }
  }

  const changePriceType = (next: PriceType) => {
    setPriceType(next)
    void refreshLines({ priceType: next, warehouse })
  }

  const changeWarehouse = (next: string) => {
    setWarehouse(next)
    void refreshLines({ priceType, warehouse: next })
  }

  const onSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
    const list = results ?? []
    if (event.key === 'ArrowDown' && list.length) {
      event.preventDefault()
      setHighlight((index) => (index + 1) % list.length)
    } else if (event.key === 'ArrowUp' && list.length) {
      event.preventDefault()
      setHighlight((index) => (index - 1 + list.length) % list.length)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      // Точний збіг артикулу (сканер) має перевагу над підсвіченим рядком.
      const exact = list.find((item) => item.article.toLowerCase() === query.trim().toLowerCase())
      const picked = exact ?? list[highlight]
      if (picked) add(picked)
    } else if (event.key === 'Escape') {
      setQuery('')
    }
  }

  const subtotalBani = lines.reduce((sum, line) => sum + lineBani(line), 0)
  const discountBani = discountToBani(discount, discountUnit, subtotalBani)
  const discountTooBig = discountBani !== null && discountBani > 0 && discountBani >= subtotalBani
  const discountInvalid = discountBani === null || discountTooBig
  const totalBani = discountInvalid ? subtotalBani : subtotalBani - discountBani
  // Порожнє «Отримано» не заважає продажу; введене має бути числом не менше за суму.
  const receivedBani = received.trim() ? toBaniOrNull(received) : null
  const receivedInvalid = received.trim() !== '' && (receivedBani === null || receivedBani < 0)
  const changeBani = receivedBani !== null && !receivedInvalid ? receivedBani - totalBani : null
  const canSell =
    Boolean(warehouse) &&
    Boolean(account) &&
    lines.length > 0 &&
    !selling &&
    !receivedInvalid &&
    !discountInvalid &&
    (changeBani === null || changeBani >= 0)

  const clear = () => {
    setLines([])
    setReceived('')
    setDiscount('')
  }

  const sell = async () => {
    if (!canSell) return
    setSelling(true)
    try {
      const body: QuickSaleBody = {
        items: lines.map((line) => ({ product: line.id, quantity: line.quantity })),
        account,
        priceType,
        warehouse,
        ...(discountBani ? { discount: discountBani / 100 } : {}),
      }
      const response = await fetch(api, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const result = (await response.json().catch(() => ({}))) as { doc?: { id: string; orderNumber?: string | null }; message?: string }
      if (!response.ok || !result.doc) {
        toast.error(errorMessage(result) ?? tc('custom:quickSale:sellFailed'))
        return
      }

      toast.success(result.message ?? tc('custom:quickSale:sold', { order: result.doc.orderNumber ?? result.doc.id }))
      setLastSale({ id: String(result.doc.id), number: result.doc.orderNumber ?? String(result.doc.id) })
      clear()
      searchRef.current?.focus()
    } catch {
      toast.error(tc('custom:quickSale:sellFailed'))
    } finally {
      setSelling(false)
    }
  }

  if (loadFailed) {
    return (
      <div className="quick-sale">
        <h1 className="quick-sale__title">{tc('custom:quickSale:title')}</h1>
        <p role="alert" className="quick-sale__error">
          {tc('custom:quickSale:loadFailed')}
        </p>
      </div>
    )
  }

  return (
    <div className="quick-sale">
      <header className="quick-sale__header">
        <h1 className="quick-sale__title">{tc('custom:quickSale:title')}</h1>
      </header>

      <div className="quick-sale__controls">
        <label className="quick-sale__field">
          <span>{tc('custom:quickSale:warehouse')}</span>
          <select value={warehouse} onChange={(event) => changeWarehouse(event.target.value)} disabled={!config}>
            {!warehouse && <option value="">{tc('custom:quickSale:noWarehouse')}</option>}
            {config?.warehouses.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <label className="quick-sale__field">
          <span>{tc('custom:quickSale:priceType')}</span>
          <select value={priceType} onChange={(event) => changePriceType(event.target.value as PriceType)} disabled={!config}>
            <option value="retail">{tc('custom:option:priceRetail')}</option>
            <option value="wholesale">{tc('custom:option:priceWholesale')}</option>
          </select>
        </label>
        <label className="quick-sale__field">
          <span>{tc('custom:quickSale:account')}</span>
          {config && config.accounts.length === 0 ? (
            <span role="alert" className="quick-sale__error">
              {tc('custom:quickSale:noAccounts')}
            </span>
          ) : (
            <select value={account} onChange={(event) => setAccount(event.target.value)} disabled={!config}>
              {config?.accounts.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          )}
        </label>
      </div>

      <div className="quick-sale__search">
        <input
          ref={searchRef}
          type="search"
          autoFocus
          autoComplete="off"
          value={query}
          placeholder={tc('custom:quickSale:search')}
          aria-label={tc('custom:quickSale:search')}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onSearchKey}
        />
        {query.trim() && (
          <ul className="quick-sale__results" role="listbox">
            {searching && results === null && <li className="quick-sale__muted">{tc('custom:quickSale:searching')}</li>}
            {results?.length === 0 && <li className="quick-sale__muted">{tc('custom:quickSale:noResults')}</li>}
            {results?.map((item, index) => (
              <li
                key={item.id}
                role="option"
                aria-selected={index === highlight}
                className="quick-sale__result"
                onMouseEnter={() => setHighlight(index)}
                onMouseDown={(event) => {
                  event.preventDefault()
                  add(item)
                }}
              >
                <span>
                  {item.title} <span className="quick-sale__muted">{item.article}</span>
                </span>
                <span className="quick-sale__muted">{tc('custom:quickSale:available', { qty: String(item.available) })}</span>
                <span className="quick-sale__num">{formatMDL(toBani(item.price))}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {lines.length === 0 ? (
        <p className="quick-sale__muted quick-sale__empty">{tc('custom:quickSale:empty')}</p>
      ) : (
        <table className="quick-sale__table">
          <thead>
            <tr>
              <th>{tc('custom:quickSale:colProduct')}</th>
              <th className="quick-sale__num">{tc('custom:quickSale:colPrice')}</th>
              <th className="quick-sale__num">{tc('custom:quickSale:colQuantity')}</th>
              <th className="quick-sale__num">{tc('custom:quickSale:colAmount')}</th>
              <th aria-label={tc('custom:quickSale:remove')} />
            </tr>
          </thead>
          <tbody>
            {lines.map((line) => (
              <tr key={line.id}>
                <td>
                  {line.title} <span className="quick-sale__muted">{line.article}</span>
                  <div className={line.quantity > line.available ? 'quick-sale__error' : 'quick-sale__muted'}>
                    {tc('custom:quickSale:available', { qty: String(line.available) })}
                  </div>
                </td>
                <td className="quick-sale__num">{formatMDL(toBani(line.price))}</td>
                <td className="quick-sale__num">
                  <input
                    className="quick-sale__qty"
                    type="number"
                    min={1}
                    step={1}
                    value={line.quantity}
                    aria-label={tc('custom:quickSale:colQuantity')}
                    onChange={(event) => setQuantity(line.id, event.target.value)}
                  />
                </td>
                <td className="quick-sale__num">{formatMDL(lineBani(line))}</td>
                <td>
                  <button type="button" className="quick-sale__remove" onClick={() => remove(line.id)} aria-label={tc('custom:quickSale:remove')}>
                    ×
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <footer className="quick-sale__footer">
        <div className="quick-sale__sums">
          <div className="quick-sale__discount">
            <label className="quick-sale__field quick-sale__received">
              <span>{tc('custom:quickSale:discount')}</span>
              <input
                inputMode="decimal"
                type="text"
                autoComplete="off"
                value={discount}
                aria-invalid={discountInvalid}
                onChange={(event) => setDiscount(event.target.value)}
              />
            </label>
            <select
              value={discountUnit}
              aria-label={tc('custom:quickSale:discountUnit')}
              onChange={(event) => setDiscountUnit(event.target.value as DiscountUnit)}
            >
              <option value="mdl">MDL</option>
              <option value="percent">%</option>
            </select>
            {discountTooBig && (
              <span role="alert" className="quick-sale__error">
                {tc('custom:quickSale:discountTooBig')}
              </span>
            )}
          </div>
          <div className="quick-sale__total">
            <div className="quick-sale__total-main">
              <span>{tc('custom:quickSale:total')}</span>
              <strong className="quick-sale__num">{formatMDL(totalBani)}</strong>
            </div>
            {/* Рядок зарезервований завжди, щоб поява суми без знижки не зсувала розмітку. */}
            <span className="quick-sale__muted quick-sale__subtotal">
              {!discountInvalid && discountBani > 0
                ? tc('custom:quickSale:withoutDiscount', { amount: formatMDL(subtotalBani) })
                : ' '}
            </span>
          </div>
          <label className="quick-sale__field quick-sale__received">
            <span>{tc('custom:quickSale:received')}</span>
            <input
              inputMode="decimal"
              type="text"
              autoComplete="off"
              value={received}
              aria-invalid={receivedInvalid}
              onChange={(event) => setReceived(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void sell()
                }
              }}
            />
          </label>
          {changeBani !== null && (
            <div className={changeBani < 0 ? 'quick-sale__change quick-sale__error' : 'quick-sale__change'}>
              {changeBani < 0 ? (
                <span>{tc('custom:quickSale:shortBy', { amount: formatMDL(-changeBani) })}</span>
              ) : (
                <>
                  <span>{tc('custom:quickSale:change')}</span>
                  <strong className="quick-sale__num">{formatMDL(changeBani)}</strong>
                </>
              )}
            </div>
          )}
        </div>
      </footer>

      <div className="quick-sale__actions">
        {lines.length > 0 && (
          <Button buttonStyle="primary" size="medium" onClick={clear} disabled={selling}>
            {tc('custom:quickSale:clear')}
          </Button>
        )}
        <Button buttonStyle="primary" size="medium" onClick={() => void sell()} disabled={!canSell}>
          {selling ? tc('custom:quickSale:selling') : tc('custom:quickSale:sell')}
        </Button>
      </div>

      {lastSale && (
        <p className="quick-sale__muted">
          {tc('custom:quickSale:lastSale')}{' '}
          <a href={formatAdminURL({ adminRoute, path: `/collections/orders/${lastSale.id}` })}>
            {tc('custom:quickSale:openOrder', { order: lastSale.number })}
          </a>
        </p>
      )}
    </div>
  )
}
