import type { PayloadRequest } from 'payload'

import { customT } from '@/i18n'

/**
 * Id товарів із ручною міткою `unavailable` серед переданих. Значення з тіла запиту:
 * невідомі id й не рядки/числа ігноруються, формат позицій перевіряє сам ендпоінт.
 */
export async function findUnavailableProductIds(req: PayloadRequest, productIds: unknown[]): Promise<Set<string>> {
  const ids = productIds.filter((id): id is string | number => typeof id === 'string' || typeof id === 'number')
  if (ids.length === 0) return new Set()

  const res = await req.payload.find({
    collection: 'products',
    where: { id: { in: ids }, unavailable: { equals: true } },
    pagination: false,
    depth: 0,
    select: { unavailable: true },
    req,
  })

  return new Set(res.docs.map((doc) => String(doc.id)))
}

/** Відповідь 409 для спроби продати товар з міткою `unavailable`. */
export function productUnavailableResponse(req: PayloadRequest, productIds: Array<string | number>): Response {
  return Response.json(
    {
      success: false,
      code: 'PRODUCT_UNAVAILABLE',
      message: customT(req.t)('custom:error:productUnavailable'),
      items: productIds.map((product) => ({ product: String(product) })),
    },
    { status: 409 },
  )
}
