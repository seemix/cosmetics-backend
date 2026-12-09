'use client'

import { useState } from 'react'
import {
  Button,
  CheckboxInput,
  Modal,
  toast,
  useConfig,
  useDocumentInfo,
  useForm,
  useFormFields,
  useFormProcessing,
  useModal,
  useTranslation,
} from '@payloadcms/ui'

import type { ShipOptions } from '@/collections/Orders/endpoints/shipOrder'
import { customT } from '@/i18n/labels'
import { formatMDL, toBani } from '@/utilities/money'

import styles from './ShipOrderButton.module.css'

const MODAL_SLUG = 'order-save-and-post'

type CashAccount = { id: string; name: string; kind?: string }

/** Дані вікна: суми в банях на момент натискання й активні каси. */
type ShipDraft = {
  totalBani: number
  paidBani: number
  advanceBani: number
  remainingBani: number
  isGuest: boolean
  accounts: CashAccount[]
  defaultAccount: string
}

const toBaniOrNull = (value: string): number | null => {
  try {
    return toBani(value)
  } catch {
    return null
  }
}

const relationID = (value: unknown): string | null => {
  if (value === null || value === undefined || value === '') return null
  if (typeof value === 'object') return relationID((value as { id?: unknown }).id)
  return String(value)
}

/** Вміст вікна: суми, каса, сума оплати й кредит. Монтується лише у відкритому вікні. */
const ShipDialog = ({
  draft,
  onCancel,
  onConfirm,
}: {
  draft: ShipDraft
  onCancel: () => void
  onConfirm: (ship: ShipOptions) => void
}) => {
  const { t } = useTranslation()
  const tc = customT(t)
  const { remainingBani, isGuest } = draft
  const [account, setAccount] = useState(draft.defaultAccount)
  const [amount, setAmount] = useState(remainingBani > 0 ? formatMDL(remainingBani).replace(/,/g, '') : '0')
  const [credit, setCredit] = useState(false)

  const due = remainingBani > 0
  const paymentBani = due ? toBaniOrNull(amount) : 0
  const creditBani = due && credit && !isGuest && paymentBani !== null ? Math.max(remainingBani - paymentBani, 0) : 0

  // Оплата не більша за залишок; без кредиту (і завжди в гостя) вона має покрити залишок повністю.
  const canConfirm =
    !due ||
    (paymentBani !== null &&
      paymentBani >= 0 &&
      paymentBani <= remainingBani &&
      (paymentBani === 0 || Boolean(account)) &&
      paymentBani + creditBani === remainingBani)

  const confirm = () => {
    if (!canConfirm) return
    onConfirm({
      ...(paymentBani ? { payment: { account, amountBani: paymentBani } } : {}),
      credit: creditBani > 0,
    })
  }

  return (
    <div className={styles.card}>
      <h2 className={styles.title}>{tc('custom:orderForm:shipHeading')}</h2>

      {due ? (
        <>
          <dl className={styles.sums}>
            <dt>{tc('custom:orderForm:shipTotal')}</dt>
            <dd>{formatMDL(draft.totalBani)}</dd>
            <dt>{tc('custom:orderForm:shipPaid')}</dt>
            <dd>{formatMDL(draft.paidBani)}</dd>
            {!isGuest && (
              <>
                <dt>{tc('custom:orderForm:shipAdvance')}</dt>
                <dd>{formatMDL(draft.advanceBani)}</dd>
              </>
            )}
            <dt className={styles.strong}>{tc('custom:orderForm:shipRemaining')}</dt>
            <dd className={styles.strong}>{formatMDL(remainingBani)}</dd>
          </dl>

          <label className={styles.field}>
            <span>{tc('custom:orderForm:shipAccount')}</span>
            {draft.accounts.length > 0 ? (
              <select value={account} onChange={(event) => setAccount(event.target.value)}>
                {draft.accounts.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            ) : (
              <span role="alert" className={styles.error}>
                {tc('custom:orderForm:shipNoAccounts')}
              </span>
            )}
          </label>

          <label className={styles.field}>
            <span>{tc('custom:orderForm:shipAmount')}</span>
            <input
              inputMode="decimal"
              type="text"
              value={amount}
              aria-invalid={paymentBani === null || paymentBani < 0 || paymentBani > remainingBani}
              onChange={(event) => setAmount(event.target.value)}
            />
          </label>

          {isGuest ? (
            <p className={styles.muted}>{tc('custom:orderForm:shipGuestHint')}</p>
          ) : (
            <div className={styles.credit}>
              <CheckboxInput
                id="order-ship-credit"
                checked={credit}
                label={tc('custom:orderForm:shipCredit')}
                onToggle={() => setCredit((value) => !value)}
              />
              {creditBani > 0 && (
                <span className={styles.muted}>
                  {tc('custom:orderForm:shipCreditAmount', { amount: formatMDL(creditBani) })}
                </span>
              )}
            </div>
          )}
        </>
      ) : (
        <p>{tc('custom:orderForm:shipNothingDue')}</p>
      )}

      <div className={styles.actions}>
        <Button buttonStyle="secondary" margin={false} onClick={onCancel} size="medium">
          {t('general:cancel')}
        </Button>
        <Button buttonStyle="primary" disabled={!canConfirm} margin={false} onClick={confirm} size="medium">
          {tc('custom:orderForm:saveAndPost')}
        </Button>
      </div>
    </div>
  )
}

/**
 * Кнопка «Зберегти і провести» (В24). Видимість для типу замовлення вирішує `ShipOrderButton` (сервер);
 * тут лише статус: наявне — збережене в `pending`, нове — не «Під замовлення» й не скасоване.
 * Натискання: перевірка форми як при «Зберегти», далі вікно з залишком до сплати
 * (сума з форми − сплачено − аванс клієнта), вибір оплати й кредиту, і відправка форми на
 * `POST /orders/ship` чи `POST /orders/:id/ship`. Відповідь форма обробляє як після «Зберегти»:
 * нове замовлення відкривається за адресою, наявне оновлюється; помилка сервера — toast, правки лишаються.
 * Остаточну перевірку суми робить сервер (`guardOrderSettlement`).
 */
export const ShipOrderButtonClient = () => {
  const { id, action, data: savedData } = useDocumentInfo()
  const { validateForm, setSubmitted, submit } = useForm()
  const processing = useFormProcessing()
  const { config } = useConfig()
  const { t } = useTranslation()
  const { openModal, closeModal } = useModal()
  const [loading, setLoading] = useState(false)
  const [draft, setDraft] = useState<ShipDraft | null>(null)

  const status = useFormFields(([fields]) => fields.status?.value)
  const total = useFormFields(([fields]) => fields.total?.value)
  const paid = useFormFields(([fields]) => fields.paidBani?.value)
  const customer = useFormFields(([fields]) => relationID(fields.customer?.value))
  const paymentType = useFormFields(([fields]) => fields.paymentType?.value)

  const tc = customT(t)
  const visible = id ? savedData?.status === 'pending' : status !== 'backorder' && status !== 'cancelled'
  if (!visible) return null

  const apiRoute = config.routes.api

  const open = async () => {
    // Як при «Зберегти»: помилки полів підсвічуються, вікно не відкривається.
    if (!(await validateForm())) {
      setSubmitted(true)
      toast.error(t('error:correctInvalidFields'))
      return
    }

    setLoading(true)
    try {
      const accountsQuery = new URLSearchParams({
        'where[isActive][equals]': 'true',
        sort: 'name',
        depth: '0',
        limit: '100',
      })
      const [preview, accountsResponse] = await Promise.all([
        customer
          ? fetch(`${apiRoute}/orders/ship-preview?customer=${encodeURIComponent(customer)}`, { credentials: 'same-origin' })
          : null,
        fetch(`${apiRoute}/cash-accounts?${accountsQuery}`, { credentials: 'same-origin' }),
      ])
      if ((preview && !preview.ok) || !accountsResponse.ok) throw new Error('load failed')

      const advanceBani = preview ? Number(((await preview.json()) as { advanceBani?: number }).advanceBani) || 0 : 0
      const accounts = ((await accountsResponse.json()) as { docs: CashAccount[] }).docs.map((item) => ({
        id: String(item.id),
        name: item.name,
        kind: item.kind,
      }))

      // Каса за замовчуванням як у «Прийняти оплату»: переказ → банк, інакше готівкова.
      const kind = paymentType === 'transfer' ? 'bank' : 'cash'
      const totalBani = toBaniOrNull(String(total ?? 0)) ?? 0
      const paidBani = id && typeof paid === 'number' ? Math.round(paid) : 0

      setDraft({
        totalBani,
        paidBani,
        advanceBani,
        remainingBani: totalBani - paidBani - advanceBani,
        isGuest: !customer,
        accounts,
        defaultAccount: (accounts.find((item) => item.kind === kind) ?? accounts[0])?.id ?? '',
      })
      openModal(MODAL_SLUG)
    } catch {
      toast.error(tc('custom:orderForm:shipLoadFailed'))
    } finally {
      setLoading(false)
    }
  }

  const ship = async (options: ShipOptions) => {
    closeModal(MODAL_SLUG)
    // Та сама адреса, що в «Зберегти» (з параметрами мови), з `/ship` після шляху документа.
    const [path, query] = (action ?? '').split('?')
    await submit({
      action: `${path}/ship${query ? `?${query}` : ''}`,
      method: 'POST',
      overrides: { ship: options },
    })
  }

  return (
    <>
      <Button buttonStyle="secondary" disabled={loading || processing} margin={false} onClick={open} size="medium">
        {tc('custom:orderForm:saveAndPost')}
      </Button>
      <Modal slug={MODAL_SLUG} className={styles.modal} closeOnBlur>
        {(props) =>
          (props as { isOpen?: boolean }).isOpen && draft ? (
            <ShipDialog draft={draft} onCancel={() => closeModal(MODAL_SLUG)} onConfirm={(options) => void ship(options)} />
          ) : null
        }
      </Modal>
    </>
  )
}
