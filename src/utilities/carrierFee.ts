/**
 * Утримання перевізника з накладеного платежу (галочка «Доставка %» у надходженні): відсоток від залишку
 * до сплати замовлення в базисних пунктах (`percent.ts`), задається в налаштуваннях обліку (`carrierFeeBp`).
 */

/** Відсоток, поки його не задано в налаштуваннях обліку: 3 % (Nova Post). */
export const DEFAULT_CARRIER_FEE_BP = 300

/** Відсоток з налаштувань обліку; порожнє значення — `DEFAULT_CARRIER_FEE_BP`. */
export const carrierFeeBpOf = (value: number | null | undefined): number =>
  typeof value === 'number' ? value : DEFAULT_CARRIER_FEE_BP

/** Утримання перевізника в банях, до найближчого бана: 740,00 MDL і 3 % → 22,20. */
export const carrierFeeBani = (dueBani: number, bp: number): number => Math.round((dueBani * bp) / 10000)

/** Відсоток для підпису: 300 → "3", 250 → "2.5". */
export const formatCarrierFeePercent = (bp: number): string => String(bp / 100)
