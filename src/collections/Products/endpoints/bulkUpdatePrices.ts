import type { Endpoint, PayloadRequest } from 'payload'

import { applyPriceChanges, parsePriceChanges } from '@/collections/Products/services/bulkPrices.service'
import { requireAdmin } from '@/endpoints/stockCacheCheck'
import { customT } from '@/i18n/labels'

/** `POST /api/products/bulk-prices`, тіло `{ items: [{ id, retailPrice?, wholesalePrice? }] }`. Лише admin. */
export const bulkUpdatePrices: Endpoint = {
  path: '/bulk-prices',
  method: 'post',
  handler: async (req: PayloadRequest): Promise<Response> => {
    const denied = requireAdmin(req)
    if (denied) return denied

    const changes = parsePriceChanges(await req.json?.().catch(() => null))
    if (!changes) return Response.json({ message: customT(req.t)('custom:bulkPrices:invalidData') }, { status: 400 })

    const updated = await applyPriceChanges(req, changes)
    req.payload.logger.info({ user: req.user?.id, changes }, 'Bulk price update')

    return Response.json({ updated })
  },
}
