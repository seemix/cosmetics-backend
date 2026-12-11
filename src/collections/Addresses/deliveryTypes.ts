/** Найбільша кількість збережених адрес одного клієнта (В28, Q5): діє для всіх, зокрема admin і системи. */
export const MAX_ADDRESSES_PER_CUSTOMER = 3

/** Код помилки в `data` відповіді REST, коли ліміт адрес досягнуто (контракт фронтенду, розд. 3.3 плану). */
export const ADDRESS_LIMIT_CODE = 'ADDRESS_LIMIT'

/**
 * Спосіб доставки замовлення — перший рівень вибору (В28, Q21):
 * `novapost` — далі `deliveryType`; `other` — інший спосіб, узгоджується з менеджером;
 * `pickup` — самовивіз з магазину, лише в адмінці. Збережена адреса завжди Nova Post.
 */
export const DELIVERY_METHODS = ['novapost', 'pickup', 'other'] as const
export type DeliveryMethod = (typeof DELIVERY_METHODS)[number]

/** Способи, які може вибрати клієнт на сайті. */
export const WEB_DELIVERY_METHODS: readonly DeliveryMethod[] = ['novapost', 'other']

/**
 * Спосіб доставки знімка замовлення. Знімки до Q21 мали лише `deliveryType`: `pickup` у ньому — самовивіз,
 * інші значення — Nova Post. Без обох полів (старий формат) способу немає.
 */
export const deliveryMethodOf = (
  snapshot: { deliveryMethod?: unknown; deliveryType?: unknown } | null | undefined,
): DeliveryMethod | null => {
  const method = snapshot?.deliveryMethod
  if (typeof method === 'string' && (DELIVERY_METHODS as readonly string[]).includes(method)) {
    return method as DeliveryMethod
  }
  if (snapshot?.deliveryType === 'pickup') return 'pickup'
  return snapshot?.deliveryType ? 'novapost' : null
}

/** Способи доставки Nova Post (другий рівень вибору), що зберігаються в адресі (В28, Q3). */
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
