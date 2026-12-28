// Any setup scripts you might need go here

// Load .env files (секрети; DATABASE_URI і зовнішні сервіси задані в vitest.config.mts)
import 'dotenv/config'
import { vi } from 'vitest'

// Запобіжник: інтеграційні тести створюють і видаляють дані, тому працюють лише з БД `*_test`.
const databaseName = /\/([^/?]+)(\?|$)/.exec(
  (process.env.DATABASE_URI ?? '').replace(/^mongodb(\+srv)?:\/\//, ''),
)?.[1]

if (!databaseName?.endsWith('_test')) {
  throw new Error(
    `Тести дозволено лише на БД з суфіксом "_test", отримано: "${databaseName ?? 'невідомо'}"`,
  )
}

// DeepL: тести не ходять у зовнішній API. Потрібний переклад тест підставляє через `vi.spyOn`.
vi.mock('deepl-node', () => ({
  Translator: class {
    async translateText() {
      return []
    }
  },
}))
