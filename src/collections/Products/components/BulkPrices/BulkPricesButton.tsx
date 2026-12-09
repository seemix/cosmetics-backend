'use client'

import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Button, Modal, useListDrawerContext, useModal, useTranslation } from '@payloadcms/ui'

import { customT } from '@/i18n/labels'

import { BulkPricesDialog } from './BulkPricesDialog'
import styles from './BulkPrices.module.css'

const MODAL_SLUG = 'products-bulk-prices'

/**
 * Кнопка праворуч від «Створити». Payload не має слота в заголовку списку, тому компонент
 * підключено через `beforeListTable`, а кнопку перенесено порталом. Якщо розмітка заголовка
 * зміниться, кнопка лишиться над таблицею.
 */
export const BulkPricesButton = () => {
  const { t } = useTranslation()
  const { openModal, closeModal } = useModal()
  const { isInDrawer } = useListDrawerContext()
  const anchor = useRef<HTMLSpanElement>(null)
  const [target, setTarget] = useState<Element | null>(null)

  useEffect(() => {
    setTarget(anchor.current?.closest('.collection-list')?.querySelector('.list-header__title-actions') ?? null)
  }, [])

  // У вікні вибору товару (з замовлення тощо) редагування цін зайве.
  if (isInDrawer) return null

  const button = (
    <Button buttonStyle="pill" margin={false} onClick={() => openModal(MODAL_SLUG)} size="small">
      {customT(t)('custom:bulkPrices:button')}
    </Button>
  )

  return (
    <>
      <span ref={anchor} />
      {target ? createPortal(button, target) : button}
      <Modal slug={MODAL_SLUG} className={styles.modal}>
        {(props) =>
          (props as { isOpen?: boolean }).isOpen ? <BulkPricesDialog onClose={() => closeModal(MODAL_SLUG)} /> : null
        }
      </Modal>
    </>
  )
}
