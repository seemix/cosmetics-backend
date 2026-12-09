'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button, toast, useConfig, useTranslation } from '@payloadcms/ui'

import { customT } from '@/i18n/labels'

import { buildChanges, parsePrice, PRICE_FIELDS, type Edits, type PriceRow } from './priceEdits'
import styles from './BulkPrices.module.css'

type Brand = { id: string; title?: string | null }
type Product = PriceRow & { title: string; article?: string | null; brand?: string | null }

/** Вміст вікна: фільтр за брендом, таблиця цін і збереження лише змінених рядків. */
export const BulkPricesDialog = ({ onClose }: { onClose: () => void }) => {
  const { t } = useTranslation()
  const tc = customT(t)
  const router = useRouter()
  const { config } = useConfig()
  const apiRoute = config.routes.api

  const [data, setData] = useState<{ brands: Brand[]; products: Product[] } | null>(null)
  const [failed, setFailed] = useState(false)
  const [brand, setBrand] = useState('')
  const [edits, setEdits] = useState<Edits>({})
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    const load = async <T,>(path: string): Promise<T[]> => {
      const response = await fetch(`${apiRoute}/${path}`, { credentials: 'same-origin', signal: controller.signal })
      if (!response.ok) throw new Error(String(response.status))
      return ((await response.json()) as { docs: T[] }).docs
    }
    const select = ['title', 'article', 'brand', ...PRICE_FIELDS].map((name) => `select[${name}]=true`).join('&')

    Promise.all([
      load<Brand>('brands?depth=0&pagination=false&sort=title&select[title]=true'),
      load<Product>(`products?depth=0&pagination=false&sort=title&${select}`),
    ])
      .then(([brands, products]) => setData({ brands, products }))
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true)
      })

    return () => controller.abort()
  }, [apiRoute])

  const rows = data?.products.filter((product) => !brand || product.brand === brand) ?? []
  // Зміни рахуються за всіма товарами: правки не губляться, коли фільтр ховає рядок.
  const { items, invalid } = buildChanges(data?.products ?? [], edits)

  const save = async () => {
    setSaving(true)
    try {
      const response = await fetch(`${apiRoute}/products/bulk-prices`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items }),
      })
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { message?: string } | null
        throw new Error(body?.message)
      }
      toast.success(tc('custom:bulkPrices:saved', { amount: String(items.length) }))
      router.refresh()
      onClose()
    } catch (error) {
      toast.error((error as Error).message || tc('custom:bulkPrices:saveFailed'))
      setSaving(false)
    }
  }

  return (
    <div className={styles.card}>
      <h2 className={styles.title}>{tc('custom:bulkPrices:heading')}</h2>

      <label className={styles.filter}>
        <span>{tc('custom:field:brand')}</span>
        <select value={brand} onChange={(event) => setBrand(event.target.value)}>
          <option value="">{tc('custom:bulkPrices:allBrands')}</option>
          {data?.brands.map((item) => (
            <option key={item.id} value={item.id}>
              {item.title || item.id}
            </option>
          ))}
        </select>
      </label>

      <div className={styles.scroll}>
        {failed ? (
          <p role="alert" className={styles.error}>
            {tc('custom:bulkPrices:loadFailed')}
          </p>
        ) : !data ? (
          <p className={styles.muted}>{t('general:loading')}</p>
        ) : rows.length === 0 ? (
          <p className={styles.muted}>{tc('custom:bulkPrices:empty')}</p>
        ) : (
          <table className={styles.table}>
            <thead>
              <tr>
                <th>{tc('custom:field:article')}</th>
                <th>{tc('custom:field:title')}</th>
                {PRICE_FIELDS.map((field) => (
                  <th key={field}>{tc(`custom:field:${field}`)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((product) => (
                <tr key={product.id}>
                  <td>{product.article}</td>
                  <td>{product.title}</td>
                  {PRICE_FIELDS.map((field) => {
                    const edit = edits[product.id]?.[field]
                    const value = edit ?? String(product[field] ?? '')
                    const parsed = edit === undefined ? undefined : parsePrice(edit, product[field])

                    return (
                      <td key={field}>
                        <input
                          type="text"
                          inputMode="decimal"
                          aria-label={`${tc(`custom:field:${field}`)}: ${product.title}`}
                          aria-invalid={parsed === null}
                          data-changed={typeof parsed === 'number'}
                          disabled={saving}
                          value={value}
                          onChange={(event) =>
                            setEdits((current) => ({
                              ...current,
                              [product.id]: { ...current[product.id], [field]: event.target.value },
                            }))
                          }
                        />
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className={styles.footer}>
        <span className={invalid ? styles.error : styles.muted}>
          {invalid
            ? tc('custom:bulkPrices:invalidPrices')
            : tc('custom:bulkPrices:changed', { amount: String(items.length) })}
        </span>
        <div className={styles.actions}>
          <Button buttonStyle="secondary" disabled={saving} margin={false} onClick={onClose} size="medium">
            {t('general:cancel')}
          </Button>
          <Button
            buttonStyle="primary"
            disabled={saving || invalid || items.length === 0}
            margin={false}
            onClick={() => void save()}
            size="medium"
          >
            {t('general:save')}
          </Button>
        </div>
      </div>
    </div>
  )
}
