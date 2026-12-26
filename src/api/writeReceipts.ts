import type { WriteTarget } from '@/api/writeTarget'
import { WriteFailure, type WriteFailureKind } from '@/lib/writeValidation'
import type { WriteCommand } from '@/types/models'

export type ReceiptState = WriteFailureKind | 'waiting' | 'sending' | 'confirmed'
export interface WriteReceipt {
  readonly requestId: string
  readonly command: WriteCommand
  readonly group: string
  readonly replayKey?: string
  readonly state: ReceiptState
  readonly time: number
  readonly error?: WriteFailure
}

/** Ephemeral only: partition by instance + endpoint, never persist a command or credential. */
const entries = new Map<symbol, readonly WriteReceipt[]>()
const byCommand = new WeakMap<WriteCommand, { scope: symbol; requestId: string }>()
const listeners = new Set<() => void>()
const empty: readonly WriteReceipt[] = []
export const getReceipts = (scope?: symbol) => (scope && entries.get(scope)) || empty
export function subscribeReceipts(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
function publish(scope: symbol, value: readonly WriteReceipt[]) {
  entries.set(scope, value.slice(0, 300))
  for (const notify of listeners) notify()
}

export function writeRequestId(cmd: WriteCommand) {
  return byCommand.get(cmd)?.requestId
}

// crypto.randomUUID is unavailable over plain HTTP on a local network.
function makeId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
    n.toString(16).padStart(2, '0'),
  ).join('')
}

export function registerWrites(
  target: WriteTarget,
  commands: readonly WriteCommand[],
  replayKeys?: readonly string[],
) {
  const group = makeId()
  const rows = commands.map((command, i): WriteReceipt => {
    const requestId = makeId()
    byCommand.set(command, { scope: target.scope, requestId })
    return {
      command,
      group,
      requestId,
      replayKey: replayKeys?.[i],
      time: Date.now(),
      state: 'waiting',
    }
  })
  publish(target.scope, [...rows, ...getReceipts(target.scope)])
}

export function recordWrite(cmd: WriteCommand, state: ReceiptState, error?: WriteFailure) {
  const ref = byCommand.get(cmd)
  if (!ref) return
  const rows = getReceipts(ref.scope)
  const index = rows.findIndex((row) => row.requestId === ref.requestId)
  if (index < 0 || (rows[index].state !== 'waiting' && rows[index].state !== 'sending')) return
  const result = [...rows]
  result[index] = { ...rows[index], state, error, time: Date.now() }
  publish(ref.scope, result)
}

export function stopWaiting(commands: readonly WriteCommand[]) {
  for (const cmd of commands) {
    const ref = byCommand.get(cmd)
    if (
      ref &&
      getReceipts(ref.scope).find((r) => r.requestId === ref.requestId)?.state === 'waiting'
    ) {
      recordWrite(cmd, 'unsent', new WriteFailure('unsent', 'targetChanged'))
    }
  }
}
