import { APIError, type PayloadRequest } from 'payload'

/**
 * Помилка у вигляді відповіді REST Payload: помилки полів (`ValidationError`) як `errors`, щоб форма
 * підсвітила поля, решта як `message` для toast.
 */
export const errorResponse = (req: PayloadRequest, error: unknown, name: string): Response => {
  if (error instanceof APIError) {
    const data = error.data as { errors?: unknown } | undefined
    const body = Array.isArray(data?.errors)
      ? { errors: [{ message: error.message, data: error.data }] }
      : { message: error.message }
    return Response.json(body, { status: error.status })
  }
  req.payload.logger.error({ err: error, msg: `${name} failed` })
  return Response.json({ message: 'Internal error' }, { status: 500 })
}
