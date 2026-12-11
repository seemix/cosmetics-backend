'use client'

import type { ReactNode } from 'react'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AnimateHeight, ChevronIcon } from '@payloadcms/ui'

import './ordersList.css'

/**
 * Плавне розгортання переліку товарів у списку замовлень.
 * Перелік виводиться окремим рядком під замовленням на всю ширину таблиці, щоб не розширювати колонку.
 * Таблицю будує Payload, тому рядок додається в DOM вручну, а вміст потрапляє в нього через портал.
 */
export const ItemsAccordion = ({ summary, children }: { summary: string; children: ReactNode }) => {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const [detail, setDetail] = useState<{ row: HTMLTableRowElement; cell: HTMLTableCellElement } | null>(null)

  useEffect(() => {
    const row = document.createElement('tr')
    row.className = 'orders-list-items-row'
    const cell = row.insertCell()
    setDetail({ row, cell })
    return () => row.remove()
  }, [])

  // Після кожного рендера: сортування могло перемістити рядок замовлення, а вибір колонок — змінити їх кількість.
  useEffect(() => {
    const orderRow = rootRef.current?.closest('tr')
    if (!detail || !orderRow) return
    if (orderRow.nextElementSibling !== detail.row) orderRow.after(detail.row)
    detail.cell.colSpan = orderRow.cells.length
  })

  return (
    <div className="orders-list-items" ref={rootRef}>
      <button
        type="button"
        className="orders-list-items__toggle"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span>{summary}</span>
        <span className={`orders-list-items__chevron${open ? ' orders-list-items__chevron--open' : ''}`}>
          <ChevronIcon />
        </span>
      </button>
      {detail &&
        createPortal(
          <AnimateHeight height={open ? 'auto' : 0} className="orders-list-items__content">
            <div className="orders-list-items__panel">{children}</div>
          </AnimateHeight>,
          detail.cell,
        )}
    </div>
  )
}
