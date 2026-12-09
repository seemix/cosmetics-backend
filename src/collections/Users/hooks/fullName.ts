import type { FieldHook } from 'payload'

export const buildFullName = (name: unknown, surname: unknown): string =>
  [name, surname]
    .map((part) => (typeof part === 'string' ? part.trim() : ''))
    .filter(Boolean)
    .join(' ')

/** Зберігається в БД, бо поле вибору користувача в адмінці шукає й сортує саме по ньому. */
export const setFullName: FieldHook = ({ data, originalDoc }) => {
  const user = { ...originalDoc, ...data }
  return buildFullName(user.name, user.surname)
}

/** Показ не залежить від того, чи записане значення вже в БД (користувачі, створені раніше). */
export const readFullName: FieldHook = ({ data, value }) => buildFullName(data?.name, data?.surname) || value
