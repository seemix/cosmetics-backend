'use client'

import { useRowLabel, useTranslation } from '@payloadcms/ui'

import { customT } from '@/i18n/labels'

type Row = {
  division?: { name?: string | null; number?: string | null } | null
  isDefault?: boolean | null
}

/** Підпис рядка відділення відправника: назва й номер відділення, позначка типового. */
export const SenderDivisionRowLabel = () => {
  const { data, rowNumber } = useRowLabel<Row>()
  const { t } = useTranslation()
  const tc = customT(t)

  const name = [data?.division?.name, data?.division?.number && `№${data.division.number}`].filter(Boolean).join(', ')
  const title = name || `${tc('custom:field:senderDivision')} ${(rowNumber ?? 0) + 1}`

  return (
    <span>
      {title}
      {data?.isDefault ? ` · ${tc('custom:field:defaultDivision')}` : ''}
    </span>
  )
}
