'use client'

import { useCallback, useEffect, useState } from 'react'
import { Button, useConfig, useDocumentInfo, useTranslation } from '@payloadcms/ui'

import { customT } from '@/i18n/labels'

/** Календарний день `YYYY-MM-DD` за годинником браузера. */
const localDay = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`

const fileName = (disposition: string | null) => {
  const encoded = disposition?.match(/filename\*=UTF-8''([^;]+)/)?.[1]
  if (encoded) return decodeURIComponent(encoded)

  return disposition?.match(/filename="([^"]+)"/)?.[1] ?? 'statement.html'
}

const errorText = (caught: unknown) => (caught instanceof Error ? caught.message : String(caught))

/** Затримка, щоб не слати запит на кожне натискання під час введення дати. */
const PREVIEW_DELAY_MS = 300

/** Виписка по клієнту за період: дати, кнопка завантаження HTML-файлу й перегляд під нею (розд. 6.5). */
export const StatementDownload = () => {
  const { id } = useDocumentInfo()
  const { config } = useConfig()
  const { t } = useTranslation()
  const tr = customT(t)
  const today = new Date()
  const [from, setFrom] = useState(localDay(new Date(today.getFullYear(), today.getMonth(), 1)))
  const [to, setTo] = useState(localDay(today))
  const [busy, setBusy] = useState(false)
  const [downloadError, setDownloadError] = useState<string | null>(null)
  /** Результат останнього запиту перегляду; `url` показує, якого періоду він стосується. */
  const [preview, setPreview] = useState<{ url: string; html?: string; error?: string } | null>(null)
  const [height, setHeight] = useState(0)

  const validPeriod = Boolean(from && to && from <= to)
  const url =
    id && validPeriod ? `${config.routes.api}/customer-balances/${id}/statement?${new URLSearchParams({ from, to })}` : null

  const request = useCallback(async (target: string, signal?: AbortSignal) => {
    const response = await fetch(target, { credentials: 'same-origin', signal })
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { message?: string }
      throw new Error(body.message ?? response.statusText)
    }

    return response
  }, [])

  useEffect(() => {
    if (!url) return

    const controller = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const html = await (await request(url, controller.signal)).text()
        if (!controller.signal.aborted) setPreview({ url, html })
      } catch (caught) {
        if (!controller.signal.aborted) setPreview({ url, error: errorText(caught) })
      }
    }, PREVIEW_DELAY_MS)

    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [request, url])

  if (!id) return null

  const current = preview && preview.url === url ? preview : null
  const error = validPeriod ? (downloadError ?? current?.error) : tr('custom:statement:invalidPeriod')

  const handleClick = async () => {
    if (!url) return

    setBusy(true)
    setDownloadError(null)

    try {
      const response = await request(url)
      const objectUrl = URL.createObjectURL(await response.blob())
      const link = document.createElement('a')
      link.href = objectUrl
      link.download = fileName(response.headers.get('Content-Disposition'))
      link.click()
      URL.revokeObjectURL(objectUrl)
    } catch (caught) {
      setDownloadError(errorText(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div style={{ marginBottom: 'var(--base)' }}>
      <h4 style={{ margin: '0 0 8px' }}>{tr('custom:statement:title')}</h4>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', gap: 12 }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          {tr('custom:statement:from')}
          <input type="date" value={from} max={to || undefined} onChange={(event) => setFrom(event.target.value)} />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          {tr('custom:statement:to')}
          <input type="date" value={to} min={from || undefined} onChange={(event) => setTo(event.target.value)} />
        </label>
        <Button buttonStyle="primary" disabled={busy || !validPeriod} onClick={handleClick} size="medium" margin={false}>
          {busy ? tr('custom:statement:downloading') : tr('custom:statement:download')}
        </Button>
      </div>
      {error && (
        <p role="alert" style={{ margin: '4px 0 0', color: 'var(--theme-error-500)' }}>
          {error}
        </p>
      )}
      {url && !current && <p style={{ margin: '12px 0 0' }}>{t('general:loading')}</p>}
      {current?.html && (
        // Без `allow-scripts`; `allow-same-origin` потрібен лише щоб виміряти висоту вмісту.
        <iframe
          title={tr('custom:statement:title')}
          srcDoc={current.html}
          sandbox="allow-same-origin"
          onLoad={(event) => setHeight(event.currentTarget.contentDocument?.body.scrollHeight ?? 0)}
          style={{
            display: 'block',
            width: '100%',
            // 64px — вертикальні поля `body` виписки, 2px — рамка.
            height: height ? height + 66 : 400,
            marginTop: 12,
            background: '#fff',
            border: '1px solid var(--theme-elevation-150)',
          }}
        />
      )}
    </div>
  )
}
