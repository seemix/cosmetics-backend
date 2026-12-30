import axios from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { callTelegram, describeTelegramError } from '@/services/notifications/telegram'

const networkError = () => new axios.AxiosError('', 'ETIMEDOUT')

const httpError = (status: number, description: string) => {
  const error = new axios.AxiosError(`Request failed with status code ${status}`)
  error.response = { status, data: { ok: false, description } } as never
  return error
}

describe('callTelegram', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  const send = (retry?: boolean) => callTelegram('token', 'sendMessage', { text: 'x' }, { retry })

  it('з’єднується лише через IPv4', async () => {
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ data: {} })
    await send()
    expect(post).toHaveBeenCalledWith(
      expect.stringContaining('/bottoken/sendMessage'),
      { text: 'x' },
      expect.objectContaining({ family: 4, timeout: expect.any(Number) }),
    )
  })

  it.each([
    ['збою мережі', networkError()],
    ['429', httpError(429, 'Too Many Requests')],
    ['502', httpError(502, 'Bad Gateway')],
  ])('з retry повторює запит після: %s', async (_, error) => {
    const post = vi
      .spyOn(axios, 'post')
      .mockRejectedValueOnce(error)
      .mockRejectedValueOnce(error)
      .mockResolvedValue({ data: { result: { message_id: 1 } } })

    const pending = send(true)
    await vi.runAllTimersAsync()

    expect((await pending).data.result.message_id).toBe(1)
    expect(post).toHaveBeenCalledTimes(3)
  })

  it('після трьох невдалих спроб кидає помилку', async () => {
    const post = vi.spyOn(axios, 'post').mockRejectedValue(networkError())
    const assertion = expect(send(true)).rejects.toMatchObject({ code: 'ETIMEDOUT' })
    await vi.runAllTimersAsync()
    await assertion
    expect(post).toHaveBeenCalledTimes(3)
  })

  it('не повторює відхилений запит (400) і виклик без retry', async () => {
    const post = vi.spyOn(axios, 'post').mockRejectedValueOnce(httpError(400, 'Bad Request'))
    await expect(send(true)).rejects.toThrow('400')
    expect(post).toHaveBeenCalledTimes(1)

    post.mockRejectedValueOnce(networkError())
    await expect(send()).rejects.toMatchObject({ code: 'ETIMEDOUT' })
    expect(post).toHaveBeenCalledTimes(2)
  })
})

describe('describeTelegramError', () => {
  it('показує код, коли текст мережевої помилки порожній', () => {
    expect(describeTelegramError(networkError())).toBe('ETIMEDOUT')
  })

  it('показує причину відмови Telegram', () => {
    expect(describeTelegramError(httpError(400, "can't parse entities"))).toContain(
      "can't parse entities",
    )
  })
})
