import { createLocalReq, getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { getOrderInvoice } from '@/collections/Orders/endpoints/getOrderInvoice'
import { en } from '@/i18n/en'
import config from '@/payload.config'
import type { User } from '@/payload-types'
import { buildInvoiceHtml, type OrderInvoice } from '@/services/orders/orderInvoice.html'

import { TestData } from './helpers/fixtures'
import { insertOrder } from './helpers/salary'
import { type AuthUser, createAdmin, deleteDocumentsDirectly } from './helpers/stock'

let payload: Payload
let data: TestData
let admin: AuthUser
let customer: User
const orders: string[] = []

const call = async (user: User | AuthUser, order: string) => {
  const req = await createLocalReq({ user: { ...user, collection: 'users' } as User }, payload)
  req.routeParams = { id: order }
  return getOrderInvoice.handler(req)
}

describe('накладна замовлення', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    data = new TestData(payload)
    admin = await createAdmin(payload, data)
    customer = await data.user()
  })

  afterAll(async () => {
    await deleteDocumentsDirectly(payload, 'orders', orders)
    await data.cleanup()
  })

  it('admin отримує HTML-сторінку з номером, покупцем і сумою', async () => {
    const id = await insertOrder(payload, { customer: String(customer.id), revenueBani: 123450 })
    orders.push(id)
    const { orderNumber } = await payload.findByID({ collection: 'orders', id, depth: 0 })

    const response = await call(admin, id)

    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toContain('text/html')
    const html = await response.text()
    expect(html).toContain(orderNumber)
    expect(html).toContain(customer.surname)
    expect(html).toContain('1,234.50')
  })

  it('шапка містить заповнені реквізити продавця, а без них її немає', () => {
    const invoice: OrderInvoice = {
      seller: { name: 'Shop <SRL>', idno: '1234567890123', address: null, phone: null },
      number: '1',
      date: '2026-01-15T10:00:00.000Z',
      cancelled: false,
      buyer: { name: null, company: null, phone: null, address: null },
      comment: null,
      items: [],
      discountBani: 0,
      totalBani: 0,
      paidBani: 0,
    }
    const t = ((key: string) => (key === 'custom:invoice:idno' ? en.custom.invoice.idno : key)) as never

    const html = buildInvoiceHtml(invoice, t)
    expect(html).toContain('<strong>Shop &lt;SRL&gt;</strong>')
    expect(html).toContain('IDNO: 1234567890123')

    const empty = buildInvoiceHtml({ ...invoice, seller: { name: null, idno: null, address: null, phone: null } }, t)
    expect(empty).not.toContain('class="seller"')
  })

  it('клієнт не отримує накладну навіть власного замовлення', async () => {
    const id = await insertOrder(payload, { customer: String(customer.id), revenueBani: 100 })
    orders.push(id)

    expect((await call(customer, id)).status).toBe(403)
  })
})
