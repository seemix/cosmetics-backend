'use client'

import { Button, useAuth, useConfig, useDocumentInfo, useFormModified, useTranslation } from '@payloadcms/ui'
import { Printer } from 'lucide-react'

import { customT } from '@/i18n/labels'

/**
 * «Друк накладної»: відкриває накладну в новій вкладці. Накладна будується зі збереженого замовлення,
 * тому з незбереженими змінами кнопка неактивна.
 */
export const PrintInvoiceButton = () => {
  const { id } = useDocumentInfo()
  const { user } = useAuth()
  const { config } = useConfig()
  const { t } = useTranslation()
  const modified = useFormModified()
  const tc = customT(t)

  const roles = (user as { roles?: string[] } | null)?.roles
  if (!id || !(roles?.includes('admin') || roles?.includes('manager'))) return null

  return (
    <Button
      buttonStyle="secondary"
      disabled={modified}
      onClick={() => window.open(`${config.routes.api}/orders/${id}/invoice`, '_blank', 'noopener')}
      size="medium"
      tooltip={modified ? tc('custom:invoice:saveFirst') : undefined}
    >
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
        <Printer aria-hidden="true" size={16} />
        {tc('custom:invoice:button')}
      </span>
    </Button>
  )
}
