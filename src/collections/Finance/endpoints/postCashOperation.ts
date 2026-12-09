import { addDataAndFileToRequest, type Endpoint, type PayloadRequest } from 'payload'

import { checkRole } from '@/access/utilities'
import { customT } from '@/i18n'
import { runInTransaction } from '@/services/documents/documentLifecycle'
import { errorResponse } from '@/utilities/errorResponse'

/**
 * `POST /api/cash-operations/post`: «Зберегти і провести» нову касову операцію. Документ створюється
 * лише чернеткою, тому створення й проведення йдуть двома кроками в одній транзакції: при помилці
 * не зберігається нічого. Тіло як у форми Payload, відповідь як у стандартного create (`{ doc, message }`).
 * Пише Local API від імені користувача (`overrideAccess: false`), тож access і хуки діють як при
 * звичайному збереженні. Наявну чернетку проводить стандартний update зі `status: 'posted'`.
 */
export const postNewCashOperation: Endpoint = {
  path: '/post',
  method: 'post',

  handler: async (req: PayloadRequest): Promise<Response> => {
    try {
      if (!checkRole(['admin', 'manager'], req.user)) return Response.json({ message: 'Forbidden' }, { status: 403 })

      await addDataAndFileToRequest(req)
      const form = { ...(req.data as Record<string, unknown> | undefined) }
      const as = { user: req.user, overrideAccess: false, depth: 0, req } as const

      const doc = await runInTransaction(req, async () => {
        const { id } = await req.payload.create({
          collection: 'cash-operations',
          data: { ...form, status: 'draft' } as never,
          ...as,
        })

        return req.payload.update({ collection: 'cash-operations', id, data: { status: 'posted' }, ...as })
      })

      return Response.json(
        { doc, message: customT(req.t)('custom:cashForm:posted', { number: doc.number ?? String(doc.id) }) },
        { status: 201 },
      )
    } catch (error) {
      return errorResponse(req, error, 'postNewCashOperation')
    }
  },
}
