/**
 * Коди статусів відправлення Nova Post (`history_tracking[].code`, нотатки N0, розд. 5.1).
 * Без серверних залежностей: файл імпортує й компонент адмінки.
 */

/**
 * Кінцеві статуси: після них трекінг не оновлюється. Документація їх не позначає; робочий список з
 * нотаток N0 (видалене, закрите, утилізоване), 9 «Livrat» підтверджено живим запитом, решта — до
 * підтвердження менеджером Nova Post (Q20). Повернення (102) не кінцеве: після нього окреме відправлення.
 */
export const FINAL_STATUS_CODES: ReadonlySet<string> = new Set(['2', '9', '10', '11', '105', '155'])

/** Часті коди, назви яких є в словнику (`custom:npStatus:<code>`); для решти — `statusText` з API румунською. */
export const LABELLED_STATUS_CODES = ['1', '4', '5', '6', '7', '8', '9', '101', '102', '103', '111', '113'] as const

export type LabelledStatusCode = (typeof LABELLED_STATUS_CODES)[number]

/**
 * Стан накладеного платежу за декларацією (`shipment.codStatus`, пише `checkCodStatus`):
 * - `none` — у відправленні немає накладеного платежу;
 * - `awaiting` — отримувач ще не заплатив;
 * - `collected` — отримувач заплатив, переказ відправнику ще не надіслано;
 * - `sent` — статус 10: переказ відправнику надіслано;
 * - `received` — статус 11: відправник отримав переказ (кінцевий, далі Nova Post не питаємо).
 */
export const COD_STATUSES = ['none', 'awaiting', 'collected', 'sent', 'received'] as const

export type CodStatus = (typeof COD_STATUSES)[number]

export const isFinalStatus = (code: unknown): boolean => code != null && FINAL_STATUS_CODES.has(String(code))

/** Ключ словника для коду статусу або `null`, якщо назви в словнику немає. */
export const statusLabelKey = (code: unknown) =>
  code != null && (LABELLED_STATUS_CODES as readonly string[]).includes(String(code))
    ? (`custom:npStatus:${String(code) as LabelledStatusCode}` as const)
    : null

/**
 * Назва статусу для людей: зі словника за кодом мовою `t`, інакше збережений `statusText` з API.
 * Без `t` (виклик поза запитом) — `statusText`.
 */
export const shipmentStatusLabel = (
  t: ((key: never) => string) | undefined,
  code: unknown,
  statusText: string | null | undefined,
): string | null => {
  const key = statusLabelKey(code)
  if (key && t) return (t as (key: string) => string)(key)
  return statusText || null
}
