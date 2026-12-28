'use client'

import {
  ConfirmationModal,
  FieldLabel,
  toast,
  useConfig,
  useDocumentInfo,
  useForm,
  useLocale,
  useModal,
  useTranslation,
} from '@payloadcms/ui'
import type { StaticLabel } from 'payload'
import { useEffect, useRef, useState } from 'react'

import { customT } from '@/i18n/labels'
import { hasTranslatableContent } from '@/services/translation/lexical'

import styles from './styles.module.css'

type Props = {
  field: { label?: StaticLabel | false; localized?: boolean; name: string; required?: boolean }
  path: string
  readOnly?: boolean
}

/**
 * `admin.components.Label` локалізованого поля верхнього рівня: мітка й кнопка «Перекласти», якщо поле
 * заповнене іншою мовою. Переклад вставляється у форму, зберігає його користувач.
 */
export const TranslatableLabel = ({ field, path, readOnly }: Props) => {
  const { id, collectionSlug } = useDocumentInfo()
  const { config } = useConfig()
  const { code: locale } = useLocale()
  const { t } = useTranslation()
  const { dispatchFields, getField, setModified } = useForm()
  const { openModal } = useModal()
  const [available, setAvailable] = useState(false)
  const [busy, setBusy] = useState(false)
  const request = useRef<AbortController | null>(null)

  const tc = customT(t)
  const modalSlug = `translate-${collectionSlug}-${id}-${path}`
  const url =
    id && collectionSlug && !readOnly
      ? `${config.routes.api}/translate-field?${new URLSearchParams({
          collection: collectionSlug,
          field: field.name,
          id: String(id),
          to: locale,
        })}`
      : null

  useEffect(() => {
    setAvailable(false)
    setBusy(false)
    if (!url) return
    const controller = new AbortController()

    const load = async () => {
      try {
        const response = await fetch(url, { credentials: 'same-origin', signal: controller.signal })
        if (!response.ok) return
        const { from } = (await response.json()) as { from: string | null }
        if (!controller.signal.aborted) setAvailable(Boolean(from))
      } catch {
        // Без відповіді кнопки просто немає.
      }
    }
    void load()

    return () => {
      controller.abort()
      // Переклад для попередньої мови не має потрапити у форму після перемикання.
      request.current?.abort()
    }
  }, [url])

  const translate = async () => {
    if (!url) return
    const controller = new AbortController()
    request.current = controller
    setBusy(true)

    try {
      const response = await fetch(url, {
        credentials: 'same-origin',
        headers: { 'Accept-Language': document.documentElement.lang },
        method: 'POST',
        signal: controller.signal,
      })
      const body = (await response.json()) as { message?: string; value?: unknown }
      if (controller.signal.aborted) return
      if (!response.ok) {
        toast.error(body.message ?? tc('custom:translate:failed'))
        return
      }
      // Редактор Lexical перечитує значення лише тоді, коли змінився `initialValue`.
      dispatchFields({ type: 'UPDATE', initialValue: body.value, path, value: body.value })
      setModified(true)
    } catch {
      if (!controller.signal.aborted) toast.error(tc('custom:translate:failed'))
    } finally {
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  const onClick = () => {
    if (hasTranslatableContent(getField(path)?.value)) openModal(modalSlug)
    else void translate()
  }

  return (
    <div className={styles.row}>
      <FieldLabel label={field.label || undefined} localized={field.localized} path={path} required={field.required} />
      {available && (
        <>
          <button className={styles.button} disabled={busy} onClick={onClick} type="button">
            {tc(busy ? 'custom:translate:busy' : 'custom:translate:action')}
          </button>
          <ConfirmationModal
            body={tc('custom:translate:overwriteBody')}
            confirmLabel={tc('custom:translate:action')}
            heading={tc('custom:translate:overwriteHeading')}
            modalSlug={modalSlug}
            onConfirm={translate}
          />
        </>
      )}
    </div>
  )
}
