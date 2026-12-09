import { formatDate } from '@/components/ReportsView/lib/format'
import type { CustomTranslationsKeys } from '@/i18n'
import { ACCOUNTING_TIME_ZONE } from '@/utilities/period'

type Props = {
  /** `accounting.stockPostedAt`; без права читання поля значення сюди не потрапляє. */
  postedAt: unknown
  language: string
  t: (key: CustomTranslationsKeys, vars: Record<string, string>) => string
}

/** Ознака проведення відвантаженого замовлення: «Проведено DD.MM.YYYY». */
export const PostedMark = ({ postedAt, language, t }: Props) => {
  if (typeof postedAt !== 'string' && !(postedAt instanceof Date)) return null

  const iso = postedAt instanceof Date ? postedAt.toISOString() : postedAt
  if (!iso) return null

  return (
    <span style={{ color: 'var(--theme-elevation-500)', fontSize: '0.85em', whiteSpace: 'nowrap' }}>
      {t('custom:ordersList:postedOn', { date: formatDate(iso, language, ACCOUNTING_TIME_ZONE) })}
    </span>
  )
}
