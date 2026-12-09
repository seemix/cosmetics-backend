import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '@/payload.config'
import { backfillUserFullName } from '../../scripts/backfill-user-full-name'

let payload: Payload
let id: string

// `fullName` ще немає в payload-types.ts, доки типи не перегенеровані.
const fullNameOf = (doc: unknown) => (doc as { fullName?: string }).fullName
const stored = async () => fullNameOf(await payload.db.findOne({ collection: 'users', where: { id: { equals: id } } }))
const asTitle = () => payload.findByID({ collection: 'users', id, depth: 0, select: { fullName: true } as never })

describe('users.fullName', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    const user = await payload.create({
      collection: 'users',
      data: { name: 'Ірина', surname: 'Тестова', email: `fullname-${Date.now()}@example.com`, phone: '1', password: 'test-password' },
      disableVerificationEmail: true,
    })
    id = user.id
  })

  afterAll(async () => {
    if (id) await payload.delete({ collection: 'users', id })
  })

  it('записується при створенні й оновлюється разом із прізвищем', async () => {
    expect(await stored()).toBe('Ірина Тестова')

    await payload.update({ collection: 'users', id, data: { surname: 'Нова' } })
    expect(await stored()).toBe('Ірина Нова')
  })

  it('показується й без збереженого значення, а backfill його записує', async () => {
    await payload.db.updateOne({ collection: 'users', id, data: { fullName: null } })
    expect(fullNameOf(await asTitle())).toBe('Ірина Нова')

    await backfillUserFullName(payload, { apply: true })
    expect(await stored()).toBe('Ірина Нова')
  })
})
