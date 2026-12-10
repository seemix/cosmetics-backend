import type { GlobalConfig } from 'payload'

import { adminOrManager } from '@/access/adminOrManager'
import { hiddenUnlessAdminOrManager } from '@/access/isAdmin'
import { label, localized } from '@/i18n'

/**
 * Пункт «Швидка продажа» в групі «Магазин» сайдбару. Глобал без полів: власні посилання плагіна сайдбару
 * мають лише статичну мітку, а глобал дає перекладену назву, групу й видимість за роллю.
 * Сторінку повністю замінює `QuickSalePage`; дані вона бере з `/api/orders/quick-sale*`.
 */
export const QuickSale: GlobalConfig = {
  slug: 'quick-sale',
  label: label('custom:quickSale:title'),
  access: {
    read: adminOrManager,
    update: () => false,
  },
  admin: {
    hidden: hiddenUnlessAdminOrManager,
    group: localized('custom:group:ecommerce'),
    components: {
      views: { edit: { root: { Component: '@/components/QuickSale#QuickSalePage' } } },
    },
  },
  fields: [],
}
