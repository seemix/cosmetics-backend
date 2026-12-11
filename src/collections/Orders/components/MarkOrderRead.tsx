'use client'

import { useConfig, useDocumentInfo } from '@payloadcms/ui'
import { useEffect } from 'react'

import { ORDER_READ_EVENT } from '@/utilities/orderReadEvent'

/** Нічого не малює: відкрита форма замовлення позначає його прочитаним. */
export const MarkOrderRead = () => {
  const {
    config: {
      routes: { api },
    },
  } = useConfig()
  const { id } = useDocumentInfo()

  useEffect(() => {
    if (!id) return

    fetch(`${api}/orders/${id}/read`, { method: 'POST', credentials: 'include' })
      .then((response) => {
        if (response.ok) window.dispatchEvent(new Event(ORDER_READ_EVENT))
      })
      // Позначка допоміжна: при помилці замовлення лишиться непрочитаним до наступного відкриття.
      .catch(() => {})
  }, [api, id])

  return null
}
