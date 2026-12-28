import type { CollectionSlug, Endpoint, PayloadRequest } from 'payload'

import { checkRole } from '@/access/utilities'
import { customT } from '@/i18n'
import { isDeeplConfigured, translateTexts } from '@/services/translation/deepl'
import { hasTranslatableContent, translateLexical } from '@/services/translation/lexical'

const TRANSLATABLE_TYPES = ['text', 'textarea', 'richText']

type Source = { from: string; value: unknown }

/**
 * Збережене значення поля іншою мовою. `null` — іншою мовою поле порожнє.
 * Читається остання чернетка: саме її бачить користувач, коли перемикає мову.
 */
const findSource = async (
  req: PayloadRequest,
  { collection, field, id, to }: { collection: string; field: string; id: string; to: string },
): Promise<Source | null> => {
  const localization = req.payload.config.localization
  if (!localization) return null

  const { locale, fallbackLocale } = req
  try {
    for (const from of localization.localeCodes.filter((code) => code !== to)) {
      const doc = await req.payload.findByID({
        collection: collection as CollectionSlug,
        id,
        locale: from as never,
        fallbackLocale: false,
        draft: true,
        depth: 0,
        disableErrors: true,
        overrideAccess: false,
        user: req.user,
        req,
      })
      const value = (doc as unknown as Record<string, unknown> | null)?.[field]
      if (hasTranslatableContent(value)) return { from, value }
    }
  } finally {
    // createLocalReq записує `locale` у передану req.
    req.locale = locale
    req.fallbackLocale = fallbackLocale
  }

  return null
}

/** Спільне для обох методів: роль, перевірка параметрів і пошук джерела. */
const withSource =
  (handle: (req: PayloadRequest, source: Source | null, to: string) => Promise<Response> | Response) =>
  async (req: PayloadRequest): Promise<Response> => {
    if (!req.user) return Response.json({ message: 'Unauthorized' }, { status: 401 })
    if (!checkRole(['admin', 'manager'], req.user)) return Response.json({ message: 'Forbidden' }, { status: 403 })

    const params = req.searchParams
    const collection = params.get('collection') ?? ''
    const field = params.get('field') ?? ''
    const id = params.get('id') ?? ''
    const to = params.get('to') ?? ''

    const localization = req.payload.config.localization
    const isLocale = Boolean(localization && localization.localeCodes.includes(to))
    const isTranslatable =
      Object.hasOwn(req.payload.collections, collection) &&
      req.payload.collections[collection as CollectionSlug].config.flattenedFields.some(
        (item) => item.name === field && 'localized' in item && item.localized && TRANSLATABLE_TYPES.includes(item.type),
      )
    if (!id || !isLocale || !isTranslatable) return Response.json({ message: 'Bad request' }, { status: 400 })

    return handle(req, await findSource(req, { collection, field, id, to }), to)
  }

/**
 * Переклад одного поля для кнопки «Перекласти» в адмінці (admin і manager), параметри в обох методів
 * однакові: `/api/translate-field?collection=products&id=&field=subtitle&to=ro`.
 * GET каже, чи є текст іншою мовою. POST перекладає його через DeepL і повертає значення для форми;
 * у базу нічого не пишеться, зберігає користувач.
 */
export const translateFieldEndpoints: Endpoint[] = [
  {
    path: '/translate-field',
    method: 'get',
    handler: withSource((_req, source) => Response.json({ from: source?.from ?? null })),
  },
  {
    path: '/translate-field',
    method: 'post',
    handler: withSource(async (req, source, to) => {
      const t = customT(req.t)
      if (!source) return Response.json({ message: t('custom:translate:noSource') }, { status: 404 })
      if (!isDeeplConfigured()) {
        req.payload.logger.warn('DEEPL_KEY is not set, field translation is unavailable')
        return Response.json({ message: t('custom:translate:notConfigured') }, { status: 503 })
      }

      const { from, value } = source
      try {
        const translated =
          typeof value === 'string'
            ? (await translateTexts([value], from, to))[0]
            : await translateLexical(value, (texts) => translateTexts(texts, from, to, { tagHandling: 'xml' }))

        return Response.json({ from, value: translated })
      } catch (err) {
        req.payload.logger.error({ err }, 'DeepL field translation failed')
        return Response.json({ message: t('custom:translate:failed') }, { status: 502 })
      }
    }),
  },
]
