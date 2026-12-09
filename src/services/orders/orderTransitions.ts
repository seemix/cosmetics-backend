import type { CustomTranslationsKeys } from '@/i18n'

/**
 * Правила переходів статусу замовлення (В20, В23, В24) в одному місці. Хуки беруть їх звідси:
 * заборонені для всіх переходи перевіряють `guardPostedOrder` і `postOrderStock`,
 * переходи менеджера — `guardManagerOrderUpdate`.
 */

/** Причина, з якої перехід статусу заборонений будь-кому. */
export type ForbiddenTransition = 'cancelledFinal' | 'postedShippedOnlyToCancelled' | 'backorderNotShippable'

type StatusLike = string | null | undefined

/**
 * Перехід `from → to` заборонений для всіх ролей:
 * - скасування кінцеве (розд. 9.1): зі `cancelled` статус не змінюється;
 * - проведене відвантажене замовлення (`posted`) з `shipped` переходить лише в `cancelled`.
 *   Замовлення, проведені до В20 при створенні, могли лишитися в `pending`, а непроведене
 *   `shipped` (історичне) статус змінювати може;
 * - `backorder → shipped` заборонено (В23): спершу резерв через `pending`.
 * Відсутній статус або той самий статус переходом не є.
 */
export const forbiddenTransition = (from: StatusLike, to: StatusLike, { posted }: { posted: boolean }): ForbiddenTransition | null => {
  if (!from || !to || from === to) return null
  if (from === 'cancelled') return 'cancelledFinal'
  if (from === 'shipped' && posted && to !== 'cancelled') return 'postedShippedOnlyToCancelled'
  if (from === 'backorder' && to === 'shipped') return 'backorderNotShippable'
  return null
}

/** Текст помилки для кожної заборони; відповідь завжди 409. */
export const FORBIDDEN_TRANSITION_ERRORS: Readonly<Record<ForbiddenTransition, CustomTranslationsKeys>> = {
  cancelledFinal: 'custom:error:cancelledOrderFinal',
  postedShippedOnlyToCancelled: 'custom:error:postedOrderStatus',
  backorderNotShippable: 'custom:error:backorderNotShippable',
}

export const FORBIDDEN_TRANSITION_STATUS = 409

/** Переходи статусу, дозволені менеджеру (В9, В23), у вигляді `від→до`. Решту робить admin. */
export const MANAGER_TRANSITIONS: ReadonlySet<string> = new Set(['pending→shipped', 'backorder→pending', 'pending→backorder'])

/** Менеджер може змінити статус `from → to`. Той самий статус переходом не є й не перевіряється тут. */
export const isManagerTransition = (from: StatusLike, to: StatusLike): boolean => MANAGER_TRANSITIONS.has(`${from}→${to}`)

/** Текст і код відповіді, коли менеджер робить недозволений перехід чи правку. */
export const MANAGER_TRANSITION_ERROR: CustomTranslationsKeys = 'custom:error:managerOrderTransition'
export const MANAGER_TRANSITION_STATUS = 403
