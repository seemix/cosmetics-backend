'use client'

import { useFormFields, useTranslation } from '@payloadcms/ui'

import { customT } from '@/i18n/labels'

import { PostedMark } from './PostedMark'

/** Під select статусу в замовленні: «Проведено <дата>» для відвантаженого проведеного. */
export const StatusPostedMark = () => {
  const status = useFormFields(([fields]) => fields.status?.value)
  const postedAt = useFormFields(([fields]) => fields['accounting.stockPostedAt']?.value)
  const { t, i18n } = useTranslation()

  if (status !== 'shipped') return null

  return <PostedMark postedAt={postedAt} language={i18n.language} t={customT(t)} />
}
