import type { TFunction } from '@payloadcms/translations'

import type { CustomTranslationsKeys } from '@/i18n'
import { formatMDL } from '@/utilities/money'
import { ACCOUNTING_TIME_ZONE } from '@/utilities/period'

/**
 * Накладна замовлення як самодостатня HTML-сторінка для друку (або «Зберегти як PDF» у браузері).
 * Стилі вбудовані, зовнішніх ресурсів немає. Мова = мова адмінки (`t`). Суми в банях.
 */

type T = TFunction<CustomTranslationsKeys>

export type InvoiceItem = { title: string; article: string | null; quantity: number; priceBani: number; amountBani: number }

export type InvoiceSeller = { name: string | null; idno: string | null; address: string | null; phone: string | null }

export type OrderInvoice = {
  seller: InvoiceSeller
  number: string
  date: string
  cancelled: boolean
  buyer: { name: string | null; company: string | null; phone: string | null; address: string | null }
  comment: string | null
  items: InvoiceItem[]
  discountBani: number
  totalBani: number
  paidBani: number
}

const escape = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')

const day = (iso: string) =>
  new Date(iso).toLocaleDateString('ru-RU', { timeZone: ACCOUNTING_TIME_ZONE, day: '2-digit', month: '2-digit', year: 'numeric' })

const STYLE = `
  :root { color-scheme: light; }
  body { font: 13px/1.4 -apple-system, "Segoe UI", Roboto, Arial, sans-serif; color: #000; background: #fff; margin: 24px auto; max-width: 800px; padding: 0 16px; }
  .seller { border-bottom: 2px solid #000; padding-bottom: 8px; margin-bottom: 16px; }
  .seller strong { display: block; font-size: 15px; }
  h1 { font-size: 20px; margin: 0 0 12px; }
  .toolbar { display: flex; justify-content: flex-end; margin-bottom: 16px; }
  .toolbar button { font: inherit; padding: 6px 16px; cursor: pointer; }
  .cancelled { border: 2px solid #b42318; color: #b42318; font-weight: 700; padding: 4px 12px; display: inline-block; margin-bottom: 12px; }
  dl.meta { display: grid; grid-template-columns: max-content 1fr; gap: 2px 16px; margin: 0 0 16px; }
  dl.meta dt { color: #555; }
  dl.meta dd { margin: 0; }
  table { width: 100%; border-collapse: collapse; }
  th, td { border: 1px solid #999; padding: 4px 8px; text-align: left; vertical-align: top; }
  th { background: #eee; font-weight: 600; }
  .num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
  dl.sums { display: grid; grid-template-columns: max-content max-content; justify-content: end; gap: 2px 24px; margin: 12px 0 0; }
  dl.sums dd { margin: 0; text-align: right; font-variant-numeric: tabular-nums; }
  dl.sums .total { font-size: 15px; font-weight: 700; }
  .signatures { display: flex; gap: 48px; margin-top: 48px; break-inside: avoid; }
  .signatures div { flex: 1; border-bottom: 1px solid #000; padding-bottom: 2px; height: 24px; }
  @page { margin: 12mm; }
  @media print { body { margin: 0; padding: 0; max-width: none; } .toolbar { display: none; } thead { display: table-header-group; } tr { break-inside: avoid; } th { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
`

/** Шапка з реквізитами продавця; без жодного заповненого поля її немає. */
const sellerBlock = (t: T, { name, idno, address, phone }: InvoiceSeller) => {
  const lines = [
    name ? `<strong>${escape(name)}</strong>` : null,
    idno ? `<div>${escape(t('custom:invoice:idno'))}: ${escape(idno)}</div>` : null,
    address ? `<div>${escape(t('custom:invoice:address'))}: ${escape(address)}</div>` : null,
    phone ? `<div>${escape(t('custom:invoice:phone'))}: ${escape(phone)}</div>` : null,
  ].filter(Boolean)

  return lines.length > 0 ? `<div class="seller" aria-label="${escape(t('custom:invoice:seller'))}">\n${lines.join('\n')}\n</div>` : ''
}

export const buildInvoiceHtml = (invoice: OrderInvoice, t: T): string => {
  const title = t('custom:invoice:title', { number: invoice.number })
  const { buyer } = invoice

  const meta = (
    [
      [t('custom:invoice:date'), day(invoice.date)],
      [t('custom:invoice:buyer'), buyer.name],
      [t('custom:invoice:company'), buyer.company],
      [t('custom:invoice:phone'), buyer.phone],
      [t('custom:invoice:address'), buyer.address],
      [t('custom:invoice:comment'), invoice.comment],
    ] as Array<[string, string | null]>
  ).filter((row): row is [string, string] => Boolean(row[1]))

  const rows = invoice.items.map(
    (item, index) => `  <tr>
    <td class="num">${index + 1}</td>
    <td>${escape(item.article ?? '')}</td>
    <td>${escape(item.title)}</td>
    <td class="num">${item.quantity}</td>
    <td class="num">${formatMDL(item.priceBani)}</td>
    <td class="num">${formatMDL(item.amountBani)}</td>
  </tr>`,
  )

  const sum = (name: string, bani: number, className = '') => {
    const attr = className ? ` class="${className}"` : ''
    return `  <dt${attr}>${escape(name)}</dt><dd${attr}>${formatMDL(bani)}</dd>`
  }

  const sums = [
    ...(invoice.discountBani > 0 ? [sum(t('custom:invoice:discount'), invoice.discountBani)] : []),
    sum(t('custom:invoice:total'), invoice.totalBani, 'total'),
    ...(!invoice.cancelled && invoice.paidBani > 0
      ? [
          sum(t('custom:invoice:paid'), invoice.paidBani),
          sum(t('custom:invoice:due'), Math.max(invoice.totalBani - invoice.paidBani, 0)),
        ]
      : []),
  ]

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<style>${STYLE}</style>
</head>
<body>
<div class="toolbar"><button type="button" onclick="window.print()">${escape(t('custom:invoice:print'))}</button></div>
${sellerBlock(t, invoice.seller)}
<h1>${escape(title)}</h1>
${invoice.cancelled ? `<div class="cancelled">${escape(t('custom:invoice:cancelled'))}</div>` : ''}
<dl class="meta">
${meta.map(([term, value]) => `  <dt>${escape(term)}</dt><dd>${escape(value)}</dd>`).join('\n')}
</dl>
<table>
<thead>
  <tr>
    <th class="num">№</th>
    <th>${escape(t('custom:invoice:colArticle'))}</th>
    <th>${escape(t('custom:invoice:colProduct'))}</th>
    <th class="num">${escape(t('custom:invoice:colQuantity'))}</th>
    <th class="num">${escape(t('custom:invoice:colPrice'))}</th>
    <th class="num">${escape(t('custom:invoice:colAmount'))}</th>
  </tr>
</thead>
<tbody>
${rows.join('\n')}
</tbody>
</table>
<dl class="sums">
${sums.join('\n')}
</dl>
<div class="signatures">
  <div>${escape(t('custom:invoice:issuedBy'))}</div>
  <div>${escape(t('custom:invoice:receivedBy'))}</div>
</div>
<script>window.addEventListener('load', () => window.print())</script>
</body>
</html>
`
}
