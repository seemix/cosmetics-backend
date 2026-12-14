'use client'

import {
  Button,
  CheckboxInput,
  Modal,
  toast,
  useAuth,
  useConfig,
  useDocumentInfo,
  useFormModified,
  useModal,
  useTranslation,
} from '@payloadcms/ui'
import { useState } from 'react'

import { deliveryMethodOf } from '@/collections/Addresses/deliveryTypes'
import type { CustomTranslationsKeys } from '@/i18n/types'
import { customT } from '@/i18n/labels'
import type { ShipmentOptions } from '@/services/novapost/shipments'

import styles from './ShipOrderButton.module.css'
import own from './ShipmentActions.module.css'

const CREATE_MODAL = 'order-create-waybill'
const CANCEL_MODAL = 'order-cancel-waybill'

type Preview = {
  problem: { code: string; fields?: string[] } | null
  codConfigured: boolean
  defaults: ShipmentOptions
  /** Відділення відправки з налаштувань; типове вже підставлене в `defaults.senderDivisionId`. */
  senderDivisions?: Array<{ id: string; label: string; isDefault: boolean }>
}

type Saved = {
  shipment?: { ttn?: string | null; createdVia?: string | null } | null
  shippingAddress?: { deliveryMethod?: string | null; deliveryType?: string | null } | null
  quickSale?: boolean | null
}

/** Тексти причин, чому декларацію не створити, за кодом відповіді ендпоінта. */
const PROBLEM_KEYS: Record<string, CustomTranslationsKeys> = {
  QUICK_SALE: 'custom:validation:ttnQuickSale',
  TTN_EXISTS: 'custom:shipmentActions:ttnExists',
  NOT_NOVAPOST: 'custom:shipmentActions:notNovaPost',
  SENDER_NOT_CONFIGURED: 'custom:shipmentActions:senderNotConfigured',
  COD_NOT_CONFIGURED: 'custom:shipmentActions:codNotConfigured',
  ADDRESS_INCOMPLETE: 'custom:shipmentActions:addressIncomplete',
}

/** Готові розміри посилки Nova Post: вага одного місця, кг, і габарити, см. */
const PRESETS = [
  { id: '2kg', kg: 2, lengthCm: 24, widthCm: 20, heightCm: 16 },
  { id: '5kg', kg: 5, lengthCm: 40, widthCm: 24, heightCm: 21 },
  { id: '10kg', kg: 10, lengthCm: 40, widthCm: 35, heightCm: 29 },
] as const

type Size = (typeof PRESETS)[number]['id'] | 'custom'

/** Готовий розмір, якому відповідають типові параметри, інакше 2 кг. */
const sizeOf = (defaults: ShipmentOptions): Size =>
  PRESETS.find(
    (preset) =>
      preset.lengthCm === defaults.lengthCm &&
      preset.widthCm === defaults.widthCm &&
      preset.heightCm === defaults.heightCm &&
      preset.kg * defaults.places === defaults.weightKg,
  )?.id ?? '2kg'

type Form = {
  size: Size
  payerType: ShipmentOptions['payerType']
  places: string
  weightKg: string
  lengthCm: string
  widthCm: string
  heightCm: string
  declaredValue: string
  cod: boolean
  codAmount: string
  description: string
  senderDivisionId: string
}

const toForm = (defaults: ShipmentOptions, codConfigured: boolean): Form => ({
  size: sizeOf(defaults),
  payerType: defaults.payerType,
  places: String(defaults.places),
  weightKg: String(defaults.weightKg),
  lengthCm: String(defaults.lengthCm),
  widthCm: String(defaults.widthCm),
  heightCm: String(defaults.heightCm),
  declaredValue: String(defaults.declaredValue),
  cod: codConfigured && defaults.codAmount !== null,
  codAmount: defaults.codAmount === null ? '' : String(defaults.codAmount),
  description: defaults.description,
  senderDivisionId: defaults.senderDivisionId ?? '',
})

const positive = (value: string) => {
  const number = Number(value.trim().replace(',', '.'))
  return Number.isFinite(number) && number > 0
}

/**
 * Вага й габарити, що підуть у декларацію: для готового розміру — з нього (вага — на кожне місце),
 * для «своїх розмірів» — з полів форми.
 */
const parcelOf = (form: Form) => {
  const preset = PRESETS.find(({ id }) => id === form.size)
  if (!preset) return { weightKg: form.weightKg, lengthCm: form.lengthCm, widthCm: form.widthCm, heightCm: form.heightCm }
  const places = Number(form.places)
  return {
    weightKg: String(preset.kg * (Number.isFinite(places) && places > 0 ? places : 1)),
    lengthCm: String(preset.lengthCm),
    widthCm: String(preset.widthCm),
    heightCm: String(preset.heightCm),
  }
}

/** Відповідь з помилкою: текст від Nova Post (поле → текст) одним рядком. */
const detailsOf = (body: { errors?: Record<string, string> }) => Object.values(body.errors ?? {}).join('; ')

/** Вміст вікна «Створити декларацію». Монтується лише у відкритому вікні. */
const CreateDialog = ({
  preview,
  busy,
  onCancel,
  onSubmit,
}: {
  preview: Preview
  busy: boolean
  onCancel: () => void
  onSubmit: (form: Form) => void
}) => {
  const { t } = useTranslation()
  const tc = customT(t)
  const [form, setForm] = useState(() => toForm(preview.defaults, preview.codConfigured))
  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((current) => ({ ...current, [key]: value }))

  const placesValid = /^\d+$/.test(form.places.trim()) && Number(form.places) >= 1 && Number(form.places) <= 20
  const custom = form.size === 'custom'
  const valid =
    placesValid &&
    (!custom ||
      (positive(form.weightKg) && positive(form.lengthCm) && positive(form.widthCm) && positive(form.heightCm))) &&
    positive(form.declaredValue) &&
    form.description.trim() !== '' &&
    (!form.cod || positive(form.codAmount))

  const input = (key: keyof Form, labelKey: CustomTranslationsKeys, ok: boolean) => (
    <label className={styles.field}>
      <span>{tc(labelKey)}</span>
      <input
        aria-invalid={!ok}
        inputMode="decimal"
        type="text"
        value={String(form[key])}
        onChange={(event) => set(key, event.target.value as never)}
      />
    </label>
  )

  return (
    <div className={`${styles.card} ${own.dialog}`}>
      <h2 className={styles.title}>{tc('custom:shipmentActions:heading')}</h2>

      <label className={styles.field}>
        <span>{tc('custom:shipmentActions:payer')}</span>
        <select value={form.payerType} onChange={(event) => set('payerType', event.target.value as Form['payerType'])}>
          <option value="Recipient">{tc('custom:option:payerRecipient')}</option>
          <option value="Sender">{tc('custom:option:payerSender')}</option>
        </select>
      </label>

      {(preview.senderDivisions?.length ?? 0) > 1 && (
        <label className={styles.field}>
          <span>{tc('custom:shipmentActions:senderDivision')}</span>
          <select value={form.senderDivisionId} onChange={(event) => set('senderDivisionId', event.target.value)}>
            {preview.senderDivisions?.map((division) => (
              <option key={division.id} value={division.id}>
                {division.isDefault ? `${division.label} · ${tc('custom:field:defaultDivision')}` : division.label}
              </option>
            ))}
          </select>
        </label>
      )}

      <div className={styles.field} role="radiogroup" aria-label={tc('custom:shipmentActions:parcelSize')}>
        <span>{tc('custom:shipmentActions:parcelSize')}</span>
        <div className={own.sizes}>
          {[
            {
              id: 'custom' as const,
              title: tc('custom:shipmentActions:customSize'),
              hint: tc('custom:shipmentActions:customSizeHint'),
            },
            ...PRESETS.map((preset) => ({
              id: preset.id,
              title: tc('custom:shipmentActions:presetWeight', { kg: preset.kg }),
              hint: tc('custom:shipmentActions:presetSize', {
                length: preset.lengthCm,
                width: preset.widthCm,
                height: preset.heightCm,
              }),
            })),
          ].map((option) => (
            <label key={option.id} className={own.size} data-checked={form.size === option.id}>
              <input
                checked={form.size === option.id}
                name="order-waybill-size"
                type="radio"
                value={option.id}
                onChange={() => set('size', option.id)}
              />
              <span className={own.sizeTitle}>{option.title}</span>
              <span className={own.sizeHint}>{option.hint}</span>
            </label>
          ))}
        </div>
      </div>

      {custom ? (
        <>
          <div className={own.row}>
            {input('places', 'custom:shipmentActions:places', placesValid)}
            {input('weightKg', 'custom:shipmentActions:weight', positive(form.weightKg))}
          </div>

          <div className={styles.field}>
            <span>{tc('custom:shipmentActions:dimensions')}</span>
            <div className={own.row3}>
              {(['lengthCm', 'widthCm', 'heightCm'] as const).map((key) => (
                <input
                  key={key}
                  aria-invalid={!positive(form[key])}
                  aria-label={tc(`custom:field:${key}`)}
                  className={own.input}
                  inputMode="decimal"
                  type="text"
                  value={form[key]}
                  onChange={(event) => set(key, event.target.value)}
                />
              ))}
            </div>
          </div>
        </>
      ) : (
        input('places', 'custom:shipmentActions:places', placesValid)
      )}

      {input('declaredValue', 'custom:shipmentActions:declaredValue', positive(form.declaredValue))}
      {input('description', 'custom:field:parcelDescription', form.description.trim() !== '')}

      <div className={styles.credit}>
        {preview.codConfigured ? (
          <>
            <CheckboxInput
              id="order-waybill-cod"
              checked={form.cod}
              label={tc('custom:shipmentActions:cod')}
              onToggle={() => set('cod', !form.cod)}
            />
            {form.cod && input('codAmount', 'custom:shipmentActions:codAmount', positive(form.codAmount))}
          </>
        ) : (
          <p className={styles.muted}>{tc('custom:shipmentActions:codUnavailable')}</p>
        )}
      </div>

      <div className={styles.actions}>
        <Button buttonStyle="secondary" margin={false} onClick={onCancel} size="medium">
          {t('general:cancel')}
        </Button>
        <Button buttonStyle="primary" disabled={!valid || busy} margin={false} onClick={() => onSubmit(form)} size="medium">
          {busy ? tc('custom:shipmentActions:creating') : tc('custom:shipmentActions:submit')}
        </Button>
      </div>
    </div>
  )
}

/**
 * Дії з декларацією Nova Post у групі «Відправлення» (В28, N10), лише для admin і manager у збереженому замовленні:
 * - «Створити декларацію» — якщо номера немає, спосіб доставки Nova Post і це не швидка продажа: вікно з платником (Q12),
 *   відділенням відправки (типове з налаштувань, вибір — якщо їх кілька),
 *   розміром посилки (готовий 2/5/10 кг або свої вага й габарити), місцями, оцінкою й накладеним платежем;
 *   `POST /orders/:id/shipment`;
 * - «Анулювати декларацію» — для створеної через API: підтвердження й `DELETE /orders/:id/shipment`;
 * - «Друк маркування» і «Друк накладної Nova Post» — для будь-якого збереженого номера:
 *   PDF з `GET /orders/:id/shipment/print` у новій вкладці.
 * Сервер змінює номер декларації, тож форма з незбереженими правками спершу має бути збережена,
 * а після успіху сторінка перезавантажується (інакше наступне «Зберегти» надіслало б старий номер).
 */
export const ShipmentActions = () => {
  const { id, savedDocumentData } = useDocumentInfo()
  const { user } = useAuth()
  const { config } = useConfig()
  const { t } = useTranslation()
  const tc = customT(t)
  const modified = useFormModified()
  const { openModal, closeModal } = useModal()
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<Preview | null>(null)

  const saved = (savedDocumentData ?? {}) as Saved
  const ttn = saved.shipment?.ttn || null
  const roles = (user as { roles?: string[] } | null)?.roles
  if (!id || !(roles?.includes('admin') || roles?.includes('manager'))) return null

  const canCreate = !ttn && saved.quickSale !== true && deliveryMethodOf(saved.shippingAddress) === 'novapost'
  const canCancel = Boolean(ttn) && saved.shipment?.createdVia === 'api'
  const canPrint = Boolean(ttn)
  if (!canCreate && !canCancel && !canPrint) return null

  const url = `${config.routes.api}/orders/${id}/shipment`

  const problemText = (problem: { code: string; fields?: string[] }) =>
    tc(PROBLEM_KEYS[problem.code] ?? 'custom:shipmentActions:failed', { fields: (problem.fields ?? []).join(', ') })

  const openCreate = async () => {
    if (modified) {
      toast.error(tc('custom:shipmentActions:saveFirst'))
      return
    }
    setBusy(true)
    try {
      const response = await fetch(url, { credentials: 'same-origin' })
      if (!response.ok) throw new Error(String(response.status))
      const body = (await response.json()) as Preview
      if (body.problem) {
        toast.error(problemText(body.problem))
        return
      }
      setPreview(body)
      openModal(CREATE_MODAL)
    } catch {
      toast.error(tc('custom:shipmentActions:loadFailed'))
    } finally {
      setBusy(false)
    }
  }

  const create = async (form: Form) => {
    setBusy(true)
    try {
      const response = await fetch(url, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          payerType: form.payerType,
          places: form.places,
          ...parcelOf(form),
          declaredValue: form.declaredValue,
          codAmount: form.cod ? form.codAmount : null,
          description: form.description,
          senderDivisionId: form.senderDivisionId || null,
        }),
      })
      const body = (await response.json().catch(() => ({}))) as {
        code?: string
        fields?: string[]
        errors?: Record<string, string>
        shipment?: { ttn: string; cost: number | null }
      }

      if (response.ok && body.shipment) {
        closeModal(CREATE_MODAL)
        toast.success(
          body.shipment.cost === null
            ? tc('custom:shipmentActions:createdNoCost', { ttn: body.shipment.ttn })
            : tc('custom:shipmentActions:created', { ttn: body.shipment.ttn, cost: body.shipment.cost }),
        )
        window.location.reload()
        return
      }
      if (body.code === 'NOVA_POST_REJECTED') toast.error(tc('custom:shipmentActions:rejected', { details: detailsOf(body) }))
      else if (body.code && PROBLEM_KEYS[body.code]) toast.error(problemText({ code: body.code, fields: body.fields }))
      else toast.error(tc('custom:shipmentActions:failed'))
    } catch {
      toast.error(tc('custom:shipmentActions:failed'))
    } finally {
      setBusy(false)
    }
  }

  const cancel = async () => {
    setBusy(true)
    try {
      const response = await fetch(url, { method: 'DELETE', credentials: 'same-origin' })
      const body = (await response.json().catch(() => ({}))) as { code?: string; errors?: Record<string, string> }
      if (response.ok) {
        closeModal(CANCEL_MODAL)
        toast.success(tc('custom:shipmentActions:cancelled'))
        window.location.reload()
        return
      }
      if (body.code === 'NOVA_POST_REJECTED') toast.error(tc('custom:shipmentActions:cancelRejected', { details: detailsOf(body) }))
      else toast.error(tc('custom:shipmentActions:failed'))
    } catch {
      toast.error(tc('custom:shipmentActions:failed'))
    } finally {
      setBusy(false)
    }
  }

  /**
   * PDF від Nova Post відкривається в новій вкладці. Вкладку відкриваємо одразу на клік (після `await`
   * браузер її заблокував би) і підставляємо PDF, коли він прийде; при помилці закриваємо й показуємо причину.
   */
  const print = async (document: 'marking' | 'waybill') => {
    const tab = window.open('', '_blank')
    setBusy(true)
    try {
      const response = await fetch(`${url}/print?document=${document}`, { credentials: 'same-origin' })
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { code?: string; errors?: Record<string, string> }
        tab?.close()
        toast.error(
          body.code === 'NOVA_POST_REJECTED'
            ? tc('custom:shipmentActions:printRejected', { details: detailsOf(body) })
            : tc('custom:shipmentActions:failed'),
        )
        return
      }
      const pdf = URL.createObjectURL(await response.blob())
      if (tab) {
        tab.opener = null
        tab.location.href = pdf
      } else {
        const link = window.document.createElement('a')
        link.href = pdf
        link.download = `${ttn}-${document}.pdf`
        link.click()
      }
      setTimeout(() => URL.revokeObjectURL(pdf), 60_000)
    } catch {
      tab?.close()
      toast.error(tc('custom:shipmentActions:failed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="field-type" style={{ marginBottom: 'var(--base)' }}>
      {canPrint && (
        <div className={own.print}>
          <Button buttonStyle="secondary" disabled={busy} margin={false} onClick={() => void print('marking')} size="small">
            {tc('custom:shipmentActions:printMarking')}
          </Button>
          <Button buttonStyle="secondary" disabled={busy} margin={false} onClick={() => void print('waybill')} size="small">
            {tc('custom:shipmentActions:printWaybill')}
          </Button>
        </div>
      )}
      {canCreate && (
        <Button buttonStyle="secondary" disabled={busy} margin={false} onClick={openCreate} size="small">
          {tc('custom:shipmentActions:create')}
        </Button>
      )}
      {canCancel && (
        <Button
          buttonStyle="secondary"
          disabled={busy}
          margin={false}
          onClick={() => (modified ? toast.error(tc('custom:shipmentActions:saveFirst')) : openModal(CANCEL_MODAL))}
          size="small"
        >
          {tc('custom:shipmentActions:cancel')}
        </Button>
      )}

      <Modal slug={CREATE_MODAL} className={styles.modal} closeOnBlur>
        {(props) =>
          (props as { isOpen?: boolean }).isOpen && preview ? (
            <CreateDialog
              busy={busy}
              preview={preview}
              onCancel={() => closeModal(CREATE_MODAL)}
              onSubmit={(form) => void create(form)}
            />
          ) : null
        }
      </Modal>

      <Modal slug={CANCEL_MODAL} className={styles.modal} closeOnBlur>
        <div className={styles.card}>
          <p>{tc('custom:shipmentActions:cancelConfirm', { ttn: ttn ?? '' })}</p>
          <div className={styles.actions}>
            <Button buttonStyle="secondary" margin={false} onClick={() => closeModal(CANCEL_MODAL)} size="medium">
              {t('general:cancel')}
            </Button>
            <Button buttonStyle="primary" disabled={busy} margin={false} onClick={() => void cancel()} size="medium">
              {busy ? tc('custom:shipmentActions:cancelling') : tc('custom:shipmentActions:cancel')}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  )
}
