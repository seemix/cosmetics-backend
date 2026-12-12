import { Endpoint, PayloadRequest } from 'payload'

import { withPublishedProducts } from '@/access/publishedProducts'
import { formatPaginatedProducts } from '@/collections/Products/services/productsByRelation.service'

/** Акційні товари (прапорець `action`) для стартової сторінки каталогу; формат той самий, що в bestsellers. */
export const getActionProducts: Endpoint = {
  path: '/action',
  method: 'get' as const,

  handler: async (req: PayloadRequest): Promise<Response> => {
    const result = await req.payload.find({
      collection: 'products',
      locale: req.locale,
      limit: 10,
      depth: 2,
      where: withPublishedProducts({ action: { equals: true } }, req.user),
      select: {
        inventory: false,
        generateSlug: false,
        _status: false,
        shortDescription: false,
        description: false,
        priceInMDL: false,
        priceInMDLEnabled: false,
        enableVariants: false,
        variants: false,
        relatedProducts: false,
      },
      req,
    })

    return Response.json(await formatPaginatedProducts(result, req))
  },
}
