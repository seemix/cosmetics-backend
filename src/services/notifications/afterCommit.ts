import type { PayloadRequest } from 'payload'

type Task = () => Promise<void>
type Entry = { run: Task; key?: string }

const QUEUE_KEY = 'afterCommitTasks'

/**
 * Хуки afterChange виконуються до коміту транзакції. Власник транзакції (ендпоінт)
 * відкриває чергу, і задачі з `runAfterCommit` чекають у ній до `flushAfterCommit`.
 */
export function openAfterCommitQueue(req: PayloadRequest): Entry[] {
  const queue: Entry[] = []
  req.context = { ...req.context, [QUEUE_KEY]: queue }
  return queue
}

const queueOf = (req: PayloadRequest) => req.context?.[QUEUE_KEY] as Entry[] | undefined

/**
 * Ставить задачу в чергу, якщо її відкрито; інакше виконує одразу. Задача з `key` замінює
 * поставлену раніше з тим самим ключем на її місці: після коміту виконується лише остання.
 */
export async function runAfterCommit(req: PayloadRequest, task: Task, key?: string): Promise<void> {
  const queue = queueOf(req)

  if (queue) {
    const index = key === undefined ? -1 : queue.findIndex((entry) => entry.key === key)
    if (index >= 0) queue[index] = { run: task, key }
    else queue.push({ run: task, key })
    return
  }

  await task()
}

/** Чи чекає в черзі задача з ключем `key`. */
export function isQueuedAfterCommit(req: PayloadRequest, key: string): boolean {
  return Boolean(queueOf(req)?.some((entry) => entry.key === key))
}

/** Виконує відкладені задачі. Викликати лише після успішного коміту. */
export async function flushAfterCommit(req: PayloadRequest, queue: Entry[]): Promise<void> {
  // Задачі, які з'являться під час виконання черги, виконуються одразу.
  if (req.context) delete req.context[QUEUE_KEY]

  for (const entry of queue) {
    try {
      await entry.run()
    } catch (error) {
      req.payload.logger.error({ err: error }, 'After-commit task failed')
    }
  }
}
