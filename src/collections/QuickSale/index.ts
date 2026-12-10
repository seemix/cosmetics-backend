import type { CollectionConfig } from 'payload'

import { adminOrManager } from '@/access/adminOrManager'
import { hiddenUnlessAdminOrManager } from '@/access/isAdmin'
import { collectionLabels, localized } from '@/i18n'

/**
 * Пункт «Швидка продажа» в групі «Магазин» сайдбару. Колекція без полів і документів: власні посилання
 * плагіна сайдбару мають лише статичну мітку, а глобали плагін ставить після всіх колекцій групи;
 * колекція дає перекладену назву, видимість за роллю й місце одразу після «Замовлень» (`sidebarFirst`).
 * Список повністю замінює `QuickSalePage`; дані вона бере з `/api/orders/quick-sale*`.
 */
export const QuickSale: CollectionConfig = {
  slug: 'quick-sale',
  labels: collectionLabels('custom:quickSale:title', 'custom:quickSale:title'),
  access: {
    read: adminOrManager,
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  admin: {
    hidden: hiddenUnlessAdminOrManager,
    group: localized('custom:group:ecommerce'),
    components: {
      views: { list: { Component: '@/components/QuickSale#QuickSalePage' } },
    },
  },
  fields: [],
}
