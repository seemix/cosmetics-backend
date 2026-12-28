import * as deepl from 'deepl-node'

import { EXTERNAL_TIMEOUT_MS, withTimeout } from '@/services/notifications/withTimeout'

/** DeepL приймає не більше 50 рядків за запит. */
const MAX_TEXTS = 50

let translator: deepl.Translator | undefined

export const isDeeplConfigured = () => Boolean(process.env.DEEPL_KEY)

/** Перекладач створюється при першому перекладі: без `DEEPL_KEY` конструктор кидає помилку. */
const getTranslator = () => (translator ??= new deepl.Translator(process.env.DEEPL_KEY ?? ''))

export const translateTexts = async (
  texts: string[],
  from: string,
  to: string,
  options?: deepl.TranslateTextOptions,
): Promise<string[]> => {
  const translated: string[] = []

  for (let start = 0; start < texts.length; start += MAX_TEXTS) {
    const chunk = texts.slice(start, start + MAX_TEXTS)
    const results = await withTimeout(
      getTranslator().translateText(chunk, from as deepl.SourceLanguageCode, to as deepl.TargetLanguageCode, options),
      EXTERNAL_TIMEOUT_MS,
      'DeepL',
    )
    if (results.length !== chunk.length) throw new Error(`DeepL: expected ${chunk.length} texts, got ${results.length}`)
    translated.push(...results.map(({ text }) => text))
  }

  return translated
}
