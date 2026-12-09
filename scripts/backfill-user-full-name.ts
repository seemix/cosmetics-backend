/**
 * Заповнює `fullName` користувачам, створеним до появи поля: без цього пошук клієнта
 * за ім'ям у полях вибору їх не знаходить.
 *
 * Запуск (з кореня проєкту, потрібен `.env` з DATABASE_URI):
 *   npx tsx scripts/backfill-user-full-name.ts [--apply]
 *
 * За замовчуванням dry-run: нічого не пишеться, друкується кількість. Повторний запуск безпечний.
 * Пише напряму через адаптер БД, без хуків колекції: змінюється лише це поле.
 */
import { pathToFileURL } from 'node:url'

import type { Payload } from 'payload'

import { buildFullName } from '../src/collections/Users/hooks/fullName'

export const backfillUserFullName = async (payload: Payload, { apply = false }: { apply?: boolean } = {}) => {
  // Читаємо з адаптера: `payload.find` повернув би вже обчислене в afterRead значення.
  const { docs } = await payload.db.find({ collection: 'users', pagination: false })
  let planned = 0

  for (const doc of docs as unknown as Array<{ id: string; name?: string; surname?: string; fullName?: string }>) {
    const fullName = buildFullName(doc.name, doc.surname)
    if (!fullName || doc.fullName === fullName) continue

    planned += 1
    if (apply) await payload.db.updateOne({ collection: 'users', id: doc.id, data: { fullName }, returning: false })
  }

  return { total: docs.length, planned, applied: apply }
}

const main = async () => {
  const { loadEnv } = await import('payload/node')
  loadEnv()
  const { getPayload } = await import('payload')
  const { default: config } = await import('../src/payload.config')
  const payload = await getPayload({ config })

  console.log(await backfillUserFullName(payload, { apply: process.argv.includes('--apply') }))
  process.exit(0)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error)
    process.exit(1)
  })
}
