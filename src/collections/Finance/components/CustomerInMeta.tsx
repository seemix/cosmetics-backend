'use client'

import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link, useConfig, useField, useTranslation } from '@payloadcms/ui'

import { customT } from '@/i18n/labels'

type Customer = { name?: string | null; surname?: string | null; email?: string | null }

/**
 * Поле «Клієнт» балансу: замість звичайного поля у формі показує посилання на клієнта в рядку
 * з датами зміни й створення, праворуч від них. Якщо рядка немає (напр. у drawer), лишається у формі.
 */
export const CustomerInMeta = ({ path }: { path: string }) => {
  const { value } = useField<string>({ path })
  const { config } = useConfig()
  const { t } = useTranslation()
  const [customer, setCustomer] = useState<Customer | null>(null)
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const [target, setTarget] = useState<Element | null>(null)

  useEffect(() => {
    if (!anchor || anchor.closest('.drawer')) return
    setTarget(document.querySelector('.collection-edit--customer-balances .doc-controls__meta'))
  }, [anchor])

  useEffect(() => {
    if (!value) return

    const controller = new AbortController()
    fetch(`${config.routes.api}/users/${value}?depth=0`, { credentials: 'same-origin', signal: controller.signal })
      .then((response) => (response.ok ? (response.json() as Promise<Customer>) : null))
      .then(setCustomer)
      .catch(() => {})

    return () => controller.abort()
  }, [config.routes.api, value])

  if (!value) return null

  const name = [customer?.name, customer?.surname].filter(Boolean).join(' ') || customer?.email || value
  const content = (
    <>
      <span className="doc-controls__label">{customT(t)('custom:field:customer')}:&nbsp;</span>
      <Link className="doc-controls__value" href={`${config.routes.admin}/collections/users/${value}`}>
        {name}
      </Link>
    </>
  )

  return (
    <div ref={setAnchor}>
      {target ? createPortal(<li className="doc-controls__value-wrap">{content}</li>, target) : content}
    </div>
  )
}
