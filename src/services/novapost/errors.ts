/**
 * Чому не вдався виклик Nova Post:
 * - `config` — немає ключа API (сервер при цьому стартує, помилка лише при виклику);
 * - `auth` — API не видав токен (ключ невірний або не `ACTIVE`);
 * - `http` — API відповів помилкою (4xx/5xx);
 * - `network` — запит не дійшов або відповідь не прочитана;
 * - `timeout` — API не відповів вчасно.
 */
export type NovaPostErrorKind = 'config' | 'auth' | 'http' | 'network' | 'timeout'

/**
 * Помилка клієнта Nova Post. Повідомлення не містить ні URL запиту (ключ передається в query
 * авторизації), ні ключа, ні токена: його можна логувати. Текст для людей формує викликач зі словника.
 */
export class NovaPostError extends Error {
  readonly kind: NovaPostErrorKind
  /** HTTP-статус відповіді; 0, якщо відповіді не було. */
  readonly status: number
  /** Перший код з тіла `{ errors: { <поле>: <код> } }`, напр. `not_found`. */
  readonly code?: string
  /**
   * Усі помилки з тіла `{ errors }` (поле → текст), напр. `{ 'parcels.0.width': 'The parcels.0.width field is required.' }`.
   * Тексти — від Nova Post про дані запиту; ключа й токена в них немає. У `message` не потрапляють.
   */
  readonly details?: Record<string, string>

  constructor(kind: NovaPostErrorKind, status = 0, code?: string, details?: Record<string, string>) {
    super(`Nova Post: ${kind}${status ? ` HTTP ${status}` : ''}${code ? ` (${code})` : ''}`)
    this.name = 'NovaPostError'
    this.kind = kind
    this.status = status
    this.code = code
    this.details = details
  }
}

/** Скільки помилок з тіла відповіді зберігаємо й скільки символів у кожній. */
const MAX_DETAILS = 20
const MAX_DETAIL_LENGTH = 300

/** Помилки з тіла `{ errors: { field: 'text' | ['text'] } }` як «поле → текст»; порожньо — `undefined`. */
export const errorDetailsOf = (body: unknown): Record<string, string> | undefined => {
  const errors = (body as { errors?: unknown } | null)?.errors
  if (!errors || typeof errors !== 'object') return undefined
  const details: Record<string, string> = {}
  for (const [field, value] of Object.entries(errors as Record<string, unknown>).slice(0, MAX_DETAILS)) {
    const text = typeof value === 'string' ? value : Array.isArray(value) && typeof value[0] === 'string' ? value[0] : undefined
    if (text) details[field.slice(0, 100)] = text.slice(0, MAX_DETAIL_LENGTH)
  }
  return Object.keys(details).length > 0 ? details : undefined
}

/** Код помилки з тіла відповіді Nova Post: `{ errors: { field: 'code' } }` або `{ errors: ['...'] }`. */
export const errorCodeOf = (body: unknown): string | undefined => {
  const errors = (body as { errors?: unknown } | null)?.errors
  if (!errors || typeof errors !== 'object') return undefined
  const first = Object.values(errors as Record<string, unknown>)[0]
  if (typeof first === 'string') return first.slice(0, 200)
  if (Array.isArray(first) && typeof first[0] === 'string') return first[0].slice(0, 200)
  return undefined
}
