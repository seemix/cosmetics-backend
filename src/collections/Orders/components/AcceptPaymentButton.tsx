'use client'

import { useCallback, useEffect, useState } from 'react'
import {
  Button,
  Tooltip,
  useAuth,
  useConfig,
  useDocumentDrawer,
  useDocumentInfo,
  useForm,
  useTranslation,
} from '@payloadcms/ui'
import { Info } from 'lucide-react'

import { customT } from '@/i18n/labels'

import './orderEditHeader.css'
import './orderEditSpacing.css'

type ButtonState = { available: true } | { available: false; message: string }

/**
 * Кнопка «Прийняти оплату»: створює чернетку надходження по замовленню (або бере наявну) і відкриває
 * її у вікні поверх замовлення. Після проведення вікно закривається, замовлення перечитується
 * (оплата, стан оплати, таблиця рухів). Коли платити нічого (скасоване, сплачене, залишок покриває
 * аванс клієнта), кнопка неактивна, а причину показує підказка.
 * Швидкої продажі (позначка `quickSale` або збережене замовлення без клієнта) кнопка не має: оплата
 * там повна одразу, кредиту немає.
 */
export const AcceptPaymentButton = () => {
  const { id, lastUpdateTime, savedDocumentData, setLastUpdateTime, updateSavedDocumentData } = useDocumentInfo()
  const { reset } = useForm()
  const { user } = useAuth()
  const { config } = useConfig()
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [hintVisible, setHintVisible] = useState(false)
  const [state, setState] = useState<ButtonState | null>(null)
  const [operationId, setOperationId] = useState<string | null>(null)
  const [pendingOpen, setPendingOpen] = useState(false)

  const [OperationDrawer, , { openDrawer, closeDrawer }] = useDocumentDrawer({
    collectionSlug: 'cash-operations',
    id: operationId ?? undefined,
  })

  const roles = (user as { roles?: string[] } | null)?.roles
  const isQuickSale = savedDocumentData?.quickSale === true || !savedDocumentData?.customer
  const visible = Boolean(id) && !isQuickSale && Boolean(roles?.includes('admin') || roles?.includes('manager'))
  const apiRoute = config.routes.api
  const tc = customT(t)

  // `lastUpdateTime`: після збереження замовлення чи проведення оплати залишок міг змінитися.
  useEffect(() => {
    if (!visible) return
    const controller = new AbortController()

    const load = async () => {
      try {
        const response = await fetch(`${apiRoute}/orders/${id}/accept-payment`, {
          credentials: 'same-origin',
          signal: controller.signal,
        })
        if (!response.ok) throw new Error(String(response.status))
        setState((await response.json()) as ButtonState)
      } catch {
        // Стан невідомий: кнопка лишається активною, причину відмови покаже POST.
        if (!controller.signal.aborted) setState({ available: true })
      }
    }
    void load()

    return () => controller.abort()
  }, [apiRoute, id, lastUpdateTime, visible])

  // Вікно відкривається, коли хук уже отримав id чернетки.
  useEffect(() => {
    if (pendingOpen && operationId) {
      setPendingOpen(false)
      openDrawer()
    }
  }, [openDrawer, operationId, pendingOpen])

  /** Перечитує замовлення: збережені дані, форму й усе, що слухає `lastUpdateTime`. */
  const reloadOrder = useCallback(async () => {
    try {
      const response = await fetch(`${apiRoute}/orders/${id}?depth=0`, { credentials: 'same-origin' })
      if (!response.ok) return
      const doc = (await response.json()) as Record<string, unknown>
      updateSavedDocumentData(doc)
      await reset(doc)
    } finally {
      setLastUpdateTime(Date.now())
    }
  }, [apiRoute, id, reset, setLastUpdateTime, updateSavedDocumentData])

  if (!visible) return null

  const handleClick = async () => {
    setBusy(true)
    setError(null)

    try {
      const response = await fetch(`${apiRoute}/orders/${id}/accept-payment`, {
        method: 'POST',
        credentials: 'same-origin',
      })
      const body = (await response.json()) as { id?: string; message?: string }

      if (!response.ok || !body.id) {
        setError(body.message ?? tc('custom:orderForm:acceptPaymentFailed'))
        return
      }

      if (body.id === operationId) openDrawer()
      else {
        setOperationId(String(body.id))
        setPendingOpen(true)
      }
    } catch {
      setError(tc('custom:orderForm:acceptPaymentFailed'))
    } finally {
      setBusy(false)
    }
  }

  const unavailable = state?.available === false ? state.message : null
  const hint = unavailable ?? tc('custom:orderForm:acceptPaymentHint')

  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
      <span
        aria-label={hint}
        onBlur={() => setHintVisible(false)}
        onFocus={() => setHintVisible(true)}
        onMouseEnter={() => setHintVisible(true)}
        onMouseLeave={() => setHintVisible(false)}
        style={{ color: 'var(--theme-elevation-500)', cursor: 'help', display: 'inline-flex', position: 'relative' }}
        tabIndex={0}
      >
        <Info aria-hidden="true" size={16} />
        <Tooltip alignCaret="left" delay={0} show={hintVisible}>
          <span>{hint}</span>
        </Tooltip>
      </span>
      <Button
        buttonStyle="primary"
        disabled={busy || !state || Boolean(unavailable)}
        onClick={handleClick}
        size="medium"
        tooltip={unavailable ?? undefined}
      >
        {tc('custom:orderForm:acceptPayment')}
      </Button>
      {error && (
        <span role="alert" style={{ color: 'var(--theme-error-500)' }}>
          {error}
        </span>
      )}
      {operationId && (
        <OperationDrawer
          onSave={({ doc }) => {
            // Проведена оплата: назад у замовлення. Збережена чернетка лишається відкритою.
            if ((doc as { status?: string } | undefined)?.status === 'posted') {
              closeDrawer()
              setOperationId(null)
              void reloadOrder()
            }
          }}
        />
      )}
    </span>
  )
}
