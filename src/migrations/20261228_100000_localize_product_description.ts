import { MigrateDownArgs, MigrateUpArgs } from '@payloadcms/db-mongodb'

type Args = Pick<MigrateUpArgs, 'payload' | 'session'>

/** Опис лежить у самих товарах і в їхніх версіях (чернетках). */
const targets = ({ payload }: Pick<Args, 'payload'>) => [
  { collection: payload.db.collections.products.collection, path: 'description' },
  { collection: payload.db.versions.products.collection, path: 'version.description' },
]

/**
 * `products.description` став локалізованим: наявний опис (`{ root }`) стає російським (`{ ru: { root } }`).
 * Румунською до перекладу віддається він же (fallback). Ідемпотентна: змінює лише старий формат.
 */
export async function up({ payload, session }: MigrateUpArgs): Promise<void> {
  for (const { collection, path } of targets({ payload })) {
    const { modifiedCount } = await collection.updateMany(
      { [`${path}.root`]: { $exists: true } },
      // $arrayToObject замість `{ ru: ... }`: інакше $set доповнив би старий об'єкт, а не замінив його.
      [{ $set: { [path]: { $arrayToObject: [[{ k: 'ru', v: `$${path}` }]] } } }],
      { session },
    )
    payload.logger.info(`localize product description: ${collection.collectionName}, ${modifiedCount} updated`)
  }
}

/** Відкат: лишається російський опис (якщо його немає, румунський), другий переклад втрачається. */
export async function down({ payload, session }: MigrateDownArgs): Promise<void> {
  for (const { collection, path } of targets({ payload })) {
    await collection.updateMany(
      { $or: [{ [`${path}.ru`]: { $exists: true } }, { [`${path}.ro`]: { $exists: true } }] },
      [{ $set: { [path]: { $ifNull: [`$${path}.ru`, `$${path}.ro`] } } }],
      { session },
    )
  }
}
