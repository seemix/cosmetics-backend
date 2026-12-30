import axios from 'axios'

/** Скільки чекаємо на одну спробу. Втрачений SYN ядро повторює через 1 і 3 с, тож 5 с вистачає. */
const ATTEMPT_TIMEOUT_MS = 5_000

/** Паузи перед повторними спробами. */
const RETRY_DELAYS_MS = [1_000, 2_000]

type TelegramOptions = {
  /**
   * Повторювати після збою мережі, 429 і 5xx. Якщо Telegram прийняв запит, але відповідь
   * загубилася, повідомлення може прийти двічі: для нового замовлення це краще за втрату.
   */
  retry?: boolean
}

/**
 * Виклик методу Telegram Bot API з таймаутом. Помилки кидає далі, обробляє викликач.
 *
 * `family: 4` обов'язковий: api.telegram.org має й IPv6-адресу, а на сервері IPv6 немає.
 * Коли адрес кілька, Node дає IPv4-спробі лише 250 мс (autoSelectFamilyAttemptTimeout) і переходить
 * до недоступної IPv6, тож одного втраченого пакета досить, щоб сповіщення пропало.
 */
export async function callTelegram(
  botToken: string,
  method: string,
  body: Record<string, unknown>,
  { retry = false }: TelegramOptions = {},
) {
  const delays = retry ? RETRY_DELAYS_MS : []

  for (let attempt = 0; ; attempt++) {
    try {
      return await axios.post(`https://api.telegram.org/bot${botToken}/${method}`, body, {
        timeout: ATTEMPT_TIMEOUT_MS,
        family: 4,
      })
    } catch (error) {
      if (attempt >= delays.length || !isTemporary(error)) throw error
      await new Promise((resolve) => setTimeout(resolve, delays[attempt]))
    }
  }
}

/** Збій мережі (відповіді немає), ліміт запитів або помилка на боці Telegram. */
const isTemporary = (error: unknown): boolean => {
  if (!axios.isAxiosError(error)) return false
  const status = error.response?.status
  return status === undefined || status === 429 || status >= 500
}

/**
 * Текст помилки для логу. Причина відмови Telegram лежить у `response.data.description`
 * (напр. "can't parse entities"), а в мережевих збоїв `message` буває порожнім, тому додаємо `code`.
 */
export const describeTelegramError = (error: unknown): string => {
  if (!axios.isAxiosError(error)) return String(error)
  const description = (error.response?.data as { description?: string } | undefined)?.description
  return [error.code, error.message, description].filter(Boolean).join(': ')
}
