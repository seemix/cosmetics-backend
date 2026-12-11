/** Способи доставки, що зберігаються в адресі (В28, Q3). Самовивіз з магазину в адресі не зберігається. */
export const DELIVERY_TYPES = ['warehouse', 'postomat', 'courier'] as const
export type DeliveryType = (typeof DELIVERY_TYPES)[number]

/**
 * Категорії пунктів Nova Post (`divisionCategory` в API) для кожного способу доставки (В28, Q17):
 * «Відділення» — звичайні, вантажні й пункти видачі партнерів; «Поштомат» — лише поштомати.
 */
export const DIVISION_CATEGORIES = {
  warehouse: ['PostBranch', 'CargoBranch', 'PUDO'],
  postomat: ['Postomat'],
} as const satisfies Partial<Record<DeliveryType, readonly string[]>>

export type DivisionCategory = (typeof DIVISION_CATEGORIES)[keyof typeof DIVISION_CATEGORIES][number]

/** Спосіб доставки до пункту Nova Post (відділення або поштомат), а не кур'єром. */
export const usesDivision = (deliveryType: unknown): deliveryType is keyof typeof DIVISION_CATEGORIES =>
  deliveryType === 'warehouse' || deliveryType === 'postomat'
