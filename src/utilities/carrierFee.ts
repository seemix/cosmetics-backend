/**
 * Утримання перевізника з накладеного платежу (галочка «Доставка 3%» у надходженні): 3 % від залишку
 * до сплати замовлення, у базисних пунктах (`percent.ts`).
 */
export const CARRIER_FEE_BP = 300

/** Утримання перевізника в банях, до найближчого бана: 740,00 MDL → 22,20. */
export const carrierFeeBani = (dueBani: number): number => Math.round((dueBani * CARRIER_FEE_BP) / 10000)
