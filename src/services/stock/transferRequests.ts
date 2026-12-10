import type { PayloadRequest, Where } from 'payload'

/**
 * Заявки на переміщення (В26): чернетки, створені manager, які чекають проведення admin.
 * Повертає лічильник і той самий відбір для списку. Роль того, хто питає, перевіряє викликач.
 */
export const getTransferRequests = async (req: PayloadRequest): Promise<{ count: number; managerIds: string[] }> => {
  const managers = await req.payload.find({
    collection: 'users',
    where: { roles: { in: ['manager'] } },
    pagination: false,
    depth: 0,
    select: {},
    req,
  })
  const managerIds = managers.docs.map((user) => String(user.id))
  if (!managerIds.length) return { count: 0, managerIds }

  const where: Where = { and: [{ status: { equals: 'draft' } }, { createdBy: { in: managerIds } }] }
  const { totalDocs } = await req.payload.count({ collection: 'stock-transfers', where, req })

  return { count: totalDocs, managerIds }
}
