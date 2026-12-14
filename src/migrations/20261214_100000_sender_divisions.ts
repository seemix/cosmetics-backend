import { MigrateDownArgs, MigrateUpArgs } from '@payloadcms/db-mongodb'

type Point = { name?: string | null; ref?: string | null; number?: string | null }
type RawSender = { settlement?: Point | null; division?: Point | null; divisions?: unknown[] | null }

/**
 * Сирий документ глобала через драйвер: старих полів `sender.settlement` і `sender.division` у схемі вже немає,
 * а модель mongoose (strict) їх не читає й не змінює.
 */
const rawSender = async ({ payload, session }: Pick<MigrateUpArgs, 'payload' | 'session'>): Promise<RawSender | null> => {
  const doc = (await payload.db.globals.collection.findOne({ globalType: 'delivery-settings' }, { session })) as { sender?: RawSender } | null
  return doc?.sender ?? null
}

/**
 * Відділень відправки тепер до трьох (`sender.divisions`, одне типове). Наявне відділення з
 * `sender.settlement` і `sender.division` стає першим рядком, позначеним типовим; старі поля прибираються.
 * Ідемпотентна: якщо рядки вже є або старого відділення немає, лише прибирає старі поля.
 */
export async function up({ payload, req, session }: MigrateUpArgs): Promise<void> {
  const sender = await rawSender({ payload, session })
  if (!sender) return

  const hasOld = Boolean(sender.settlement?.ref || sender.division?.ref)
  if (hasOld && !(sender.divisions?.length ?? 0)) {
    const settings = await payload.findGlobal({ slug: 'delivery-settings', depth: 0, req })
    await payload.updateGlobal({
      slug: 'delivery-settings',
      data: {
        sender: {
          ...settings.sender,
          divisions: [
            {
              settlement: { name: sender.settlement?.name ?? null, ref: sender.settlement?.ref ?? null },
              division: {
                name: sender.division?.name ?? null,
                number: sender.division?.number ?? null,
                ref: sender.division?.ref ?? null,
              },
              isDefault: true,
            },
          ],
        },
      },
      req,
    })
    payload.logger.info('sender divisions: the existing sender branch moved to sender.divisions as the default')
  }

  await payload.db.globals.collection.updateOne(
    { globalType: 'delivery-settings' },
    { $unset: { 'sender.settlement': '', 'sender.division': '' } },
    { session },
  )
}

/** Відкат: типове відділення повертається в `sender.settlement` і `sender.division`, рядки прибираються. */
export async function down({ payload, session }: MigrateDownArgs): Promise<void> {
  const sender = await rawSender({ payload, session })
  const rows = (sender?.divisions ?? []) as Array<{ settlement?: Point; division?: Point; isDefault?: boolean }>
  const row = rows.find((item) => item.isDefault) ?? rows[0]
  if (!row) return

  await payload.db.globals.collection.updateOne(
    { globalType: 'delivery-settings' },
    {
      $set: { 'sender.settlement': row.settlement ?? {}, 'sender.division': row.division ?? {} },
      $unset: { 'sender.divisions': '' },
    },
    { session },
  )
  payload.logger.info('sender divisions: the default branch moved back to sender.settlement and sender.division')
}
