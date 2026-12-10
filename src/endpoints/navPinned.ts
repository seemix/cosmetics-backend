import type { Endpoint, PayloadRequest, Where } from 'payload'

import { checkRole } from '@/access/utilities'

/** Закріплений пункт бічного меню у форматі `payload-sidebar-plugin`. */
export type PinnedItem = { slug: string; type: 'collection' | 'global' | 'custom'; order: number }

const KEY = 'nav-pinned'
const TYPES: ReadonlyArray<unknown> = ['collection', 'global', 'custom']

type PanelUser = NonNullable<PayloadRequest['user']>

const isItem = (value: unknown): value is Pick<PinnedItem, 'slug' | 'type'> => {
  const item = value as Partial<PinnedItem> | null | undefined
  return typeof item?.slug === 'string' && item.slug !== '' && TYPES.includes(item.type)
}

const same = (a: Pick<PinnedItem, 'slug' | 'type'>, b: Pick<PinnedItem, 'slug' | 'type'>) =>
  a.slug === b.slug && a.type === b.type

const ownPreference = (user: PanelUser): Where => ({
  and: [
    { key: { equals: KEY } },
    { 'user.value': { equals: user.id } },
    { 'user.relationTo': { equals: user.collection } },
  ],
})

const readPinned = async (req: PayloadRequest, user: PanelUser): Promise<PinnedItem[]> => {
  const { docs } = await req.payload.find({
    collection: 'payload-preferences',
    where: ownPreference(user),
    limit: 1,
    depth: 0,
    req,
  })

  return (docs[0]?.value as { pinnedItems?: PinnedItem[] } | undefined)?.pinnedItems ?? []
}

const savePinned = async (req: PayloadRequest, user: PanelUser, items: Array<Pick<PinnedItem, 'slug' | 'type'>>) => {
  const pinnedItems: PinnedItem[] = items.map(({ slug, type }, order) => ({ slug, type, order }))

  await req.payload.db.upsert({
    collection: 'payload-preferences',
    data: { key: KEY, user: { relationTo: user.collection, value: user.id }, value: { pinnedItems } },
    where: ownPreference(user),
    req,
  })

  return Response.json({ success: true, pinnedItems })
}

/** Доступ лише користувачам адмінки; кожен читає й змінює тільки свої закріплення. */
const forPanelUser =
  (handler: (req: PayloadRequest, user: PanelUser) => Promise<Response>) =>
  async (req: PayloadRequest): Promise<Response> => {
    if (!req.user) return Response.json({ error: 'Unauthorized' }, { status: 401 })
    if (!checkRole(['admin', 'manager'], req.user)) return Response.json({ error: 'Forbidden' }, { status: 403 })

    return handler(req, req.user)
  }

const body = async (req: PayloadRequest): Promise<Record<string, unknown>> => {
  try {
    return ((await req.json?.()) ?? {}) as Record<string, unknown>
  } catch {
    return {}
  }
}

const invalid = () => Response.json({ error: 'Invalid request' }, { status: 400 })

/**
 * Закріплені пункти меню. `payload-sidebar-plugin` звертається до `/api/nav/*`, але самих маршрутів
 * не має: без них закріплення зникають після перезавантаження сторінки. Зберігаються в
 * `payload-preferences` користувача, тож переживають перелогін і однакові на всіх пристроях.
 */
export const navPinnedEndpoints: Endpoint[] = [
  {
    path: '/nav/pinned',
    method: 'get',
    handler: forPanelUser(async (req, user) => Response.json({ pinnedItems: await readPinned(req, user) })),
  },
  {
    path: '/nav/pin',
    method: 'post',
    handler: forPanelUser(async (req, user) => {
      const item = await body(req)
      if (!isItem(item)) return invalid()
      const items = await readPinned(req, user)

      return savePinned(req, user, items.some((pinned) => same(pinned, item)) ? items : [...items, item])
    }),
  },
  {
    path: '/nav/unpin',
    method: 'post',
    handler: forPanelUser(async (req, user) => {
      const item = await body(req)
      if (!isItem(item)) return invalid()
      const items = await readPinned(req, user)

      return savePinned(req, user, items.filter((pinned) => !same(pinned, item)))
    }),
  },
  {
    path: '/nav/reorder',
    method: 'post',
    handler: forPanelUser(async (req, user) => {
      const { items } = await body(req)
      if (!Array.isArray(items) || !items.every(isItem)) return invalid()

      return savePinned(req, user, items)
    }),
  },
]
