import type { DeadLetterResponse } from '@/types/api'

/** The write queue is a complete list, not a page. Missing rows are not a zero count. */
export function validWriteQueue(data: DeadLetterResponse | undefined): data is DeadLetterResponse {
  return (
    !!data &&
    Array.isArray(data.failed_writes) &&
    data.count === data.failed_writes.length &&
    data.failed_writes.every(
      (entry) =>
        typeof entry?.command?.driver === 'string' &&
        typeof entry.command.tag === 'string' &&
        typeof entry.error === 'string' &&
        typeof entry.failed_at === 'string' &&
        Number.isSafeInteger(entry.attempts) &&
        entry.attempts >= 0,
    )
  )
}
