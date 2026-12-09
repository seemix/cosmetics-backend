'use client'

import type { CustomTranslationsKeys } from '@/i18n'
import type { CashMoveItem, CashReport } from '@/services/reports/cash.service'

import { DataTable, DateText, DocLink, Money, Pager, Section, useReports } from '../parts/Ui'

const OPERATION_LABELS: Record<NonNullable<CashMoveItem['operationType']>, CustomTranslationsKeys> = {
  expense: 'custom:option:opExpense',
  transfer: 'custom:option:opTransfer',
  supplier_payment: 'custom:option:opSupplierPayment',
  customer_receipt: 'custom:option:opCustomerReceipt',
  customer_refund: 'custom:option:opCustomerRefund',
}

export const CashTab = ({ data, onPage }: { data: CashReport; onPage: (page: number) => void }) => {
  const { t } = useReports()

  const kind = (row: CashMoveItem) => {
    if (row.operationType) return t(OPERATION_LABELS[row.operationType])

    return row.docCollection === 'opening-balances' ? t('custom:reports:cashOpeningDoc') : '—'
  }

  // Рух від службового джерела (не документ адмінки) посилання не має.
  const linkable = (row: CashMoveItem) => row.docCollection === 'cash-operations' || row.docCollection === 'opening-balances'

  return (
    <>
      <Section title={t('custom:reports:byAccount')} hint={t('custom:reports:cashHint')}>
        <DataTable
          caption={t('custom:reports:byAccount')}
          rows={data.accounts}
          rowKey={(row) => row.account}
          columns={[
            {
              header: t('custom:term:cashAccount'),
              cell: (row) => <DocLink collection="cash-accounts" id={row.account}>{row.name ?? '—'}</DocLink>,
            },
            { header: t('custom:reports:colCashOpening'), numeric: true, cell: (row) => <Money bani={row.openingBani} /> },
            { header: t('custom:reports:colCashIn'), numeric: true, cell: (row) => <Money bani={row.inBani} /> },
            { header: t('custom:reports:colCashOut'), numeric: true, cell: (row) => <Money bani={row.outBani} /> },
            { header: t('custom:reports:colCashClosing'), numeric: true, cell: (row) => <Money bani={row.closingBani} /> },
          ]}
          footer={[
            t('custom:term:total'),
            <Money key="opening" bani={data.totals.openingBani} />,
            <Money key="in" bani={data.totals.inBani} />,
            <Money key="out" bani={data.totals.outBani} />,
            <Money key="closing" bani={data.totals.closingBani} strong />,
          ]}
        />
      </Section>
      <Section title={t('custom:reports:cashMovesList')}>
        <DataTable
          caption={t('custom:reports:cashMovesList')}
          rows={data.items}
          rowKey={(row) => row.id}
          columns={[
            { header: t('custom:term:date'), cell: (row) => <DateText iso={row.date} /> },
            {
              header: t('custom:term:number'),
              cell: (row) => (
                <DocLink collection={row.docCollection ?? ''} id={linkable(row) ? row.docId : null}>
                  {row.docNumber ?? '—'}
                </DocLink>
              ),
            },
            {
              header: t('custom:term:kind'),
              cell: (row) => (
                <>
                  {kind(row)}
                  {row.reversal && <small className="reports__muted"> · {t('custom:status:reversed')}</small>}
                </>
              ),
            },
            { header: t('custom:term:cashAccount'), cell: (row) => row.account?.name ?? '—' },
            { header: t('custom:term:amount'), numeric: true, cell: (row) => <Money bani={row.deltaBani} /> },
          ]}
        />
        <Pager pagination={data.pagination} onPage={onPage} />
      </Section>
    </>
  )
}
