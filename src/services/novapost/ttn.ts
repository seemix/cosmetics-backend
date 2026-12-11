/** Номер декларації Nova Post (Q19): чотири латинські літери й десять цифр, напр. `SHMD7952188063`. */
export const TTN_PATTERN = /^[A-Z]{4}\d{10}$/

/** Без пробілів, верхній регістр. Порожнє значення стає `null`. */
export const normalizeTtn = (value: unknown): string | null =>
  typeof value === 'string' ? value.replace(/\s+/g, '').toUpperCase() || null : null
