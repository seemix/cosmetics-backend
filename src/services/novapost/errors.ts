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

  constructor(kind: NovaPostErrorKind, status = 0, code?: string) {
    super(`Nova Post: ${kind}${status ? ` HTTP ${status}` : ''}${code ? ` (${code})` : ''}`)
    this.name = 'NovaPostError'
    this.kind = kind
    this.status = status
    this.code = code
  }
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
