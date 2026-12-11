/**
 * Які документи вважаються непроведеними; скасовані й сторновані не рахуються.
 * Спільне для бічного меню та карток дашборда.
 */
export const DRAFT_COUNTERS = [
  { slug: 'orders', statuses: ['pending', 'backorder'] },
  { slug: 'stock-transfers', statuses: ['draft'] },
] as const
