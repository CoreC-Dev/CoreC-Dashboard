import { useSyncExternalStore } from 'react'
import { writeRequestId } from '@/api/writeReceipts'
import { type WriteTarget, writeScope } from '@/api/writeTarget'
import type { ToolResult } from '@/types/assistant'
import type { WriteCommand } from '@/types/models'

type Status = 'running' | 'executed' | 'read' | 'failed' | 'unknown' | 'rejected' | 'unsent'
export interface ToolReceipt {
  id: number
  time: number
  target: string
  name: string
  status: Status
  summary?: string
  command?: WriteCommand
  detail?: string
  partial?: boolean
  requestId?: string
}

// A tool is an independent operation, not a model reply. Retain compact receipts
// in this tab across stops, transcript resets, panel unmounts and late responses.
const byScope = new Map<symbol, ToolReceipt[]>()
const empty: ToolReceipt[] = []
const listeners = new Set<() => void>()
let sequence = 0
function subscribe(fn: () => void) {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}
function snapshot() {
  const scope = writeScope()
  return (scope && byScope.get(scope)) || empty
}
export function useToolReceipts() {
  return useSyncExternalStore(subscribe, snapshot)
}

export function trackTool(
  target: WriteTarget,
  name: string,
  write: boolean,
  signal: AbortSignal,
  args: Record<string, unknown>,
) {
  const id = ++sequence
  const detail = [args.name, args.driver, args.device, args.tag, args.key]
    .filter((v) => typeof v === 'string')
    .join('/')
    .slice(0, 200)
  const publish = (
    status: Status,
    summary?: string,
    command?: WriteCommand,
    result?: ToolResult,
  ) => {
    const row: ToolReceipt = {
      id,
      name,
      target: target.label,
      status,
      time: Date.now(),
      summary: [detail, summary !== detail ? summary?.slice(0, 300) : null]
        .filter(Boolean)
        .join(' · '),
      command,
      detail: !write && result && !result.failed ? result.content : undefined,
      partial: result?.evidence === false,
      requestId: command && writeRequestId(command),
    }
    const previous = byScope.get(target.scope) ?? []
    byScope.set(target.scope, [row, ...previous.filter((r) => r.id !== id)].slice(0, 100))
    for (const notify of listeners) notify()
  }
  let dispatched = false
  let prepared: WriteCommand | undefined
  const abort = () => {
    if (write) publish(dispatched ? 'unknown' : 'unsent', undefined, prepared)
  }
  signal.addEventListener('abort', abort, { once: true })
  return {
    start(command?: WriteCommand) {
      dispatched = true
      prepared = command
      publish('running', undefined, command)
    },
    finish(result: ToolResult, command?: WriteCommand) {
      signal.removeEventListener('abort', abort)
      const status = result.failed
        ? (result.outcome ?? (write ? 'unknown' : 'failed'))
        : write
          ? 'executed'
          : 'read'
      publish(status, result.toolError ?? result.summary, command, result)
    },
  }
}
