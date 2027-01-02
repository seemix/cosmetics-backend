import { Product } from '@/payload-types'

export type OrderItem = {
  product: string | Product
  quantity: number
  price: number
  id?: string
}

export type ShippingAddress = {
  name: string
  surname: string
  phone: string
  email: string
  /** Читабельний текст: у новому форматі його складає `buildShippingSnapshot` зі знімка Nova Post. */
  city: string
  address: string
  /** Спосіб доставки (Q21); для `other` адреси немає — її узгоджує менеджер. */
  deliveryMethod?: 'novapost' | 'pickup' | 'other' | null
  deliveryType?: 'warehouse' | 'postomat' | 'courier' | null
  settlementName?: string | null
  divisionName?: string | null
  divisionNumber?: string | null
}

export type CustomOrder = {
  id: string
  orderNumber: string
  items: OrderItem[]
  total: number
  paymentType: 'cash' | 'transfer'
  SRL?: string,
  promoCodeApplied?: string
  discount?: number
  status: 'pending' | 'backorder' | 'shipped' | 'cancelled'
  shippingAddress: ShippingAddress
  comment?: string
  /** Мова сайту, якою клієнт оформив замовлення; у старих і створених в адмінці порожня. */
  clientLocale?: 'ru' | 'ro' | null
  createdAt?: string
  updatedAt?: string
}