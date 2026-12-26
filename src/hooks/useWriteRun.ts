import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { useWriteTag } from '@/api/hooks'
import { prepareWrites } from '@/api/writePreview'
import {
  getReceipts,
  recordWrite,
  registerWrites,
  stopWaiting,
  subscribeReceipts,
} from '@/api/writeReceipts'
import {
  captureWriteTarget,
  isWriteTargetCurrent,
  type WriteTarget,
  writeScope,
} from '@/api/writeTarget'
import { WriteFailure, writeErrorMessage, writeFailureKind } from '@/lib/writeValidation'
import type { DeadLetterEntry, WriteCommand } from '@/types/models'

export function useWriteReceipts() {
  const scope = writeScope()
  return useSyncExternalStore(subscribeReceipts, () => getReceipts(scope))
}

interface Approval {
  readonly commands: readonly WriteCommand[]
  readonly target: WriteTarget
  readonly batch: boolean
  readonly entries?: readonly DeadLetterEntry[]
  readonly keys?: readonly string[]
}

/** A run belongs to this mounted surface. Never abort or retry a submitted request. */
export function useWriteRun(disabled: boolean) {
  const { t } = useTranslation()
  const { mutateAsync } = useWriteTag()
  const [approval, setApproval] = useState<Approval | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const current = useRef<AbortController | null>(null)
  const running = useRef<readonly WriteCommand[] | null>(null)

  const stop = useCallback(() => {
    current.current?.abort()
    current.current = null
    if (running.current) stopWaiting(running.current)
    running.current = null
  }, [])

  useLayoutEffect(() => {
    if (disabled) {
      stop()
      setApproval(null)
      setPending(false)
    }
    return stop
  }, [disabled, stop])

  async function stage(
    commands: WriteCommand[],
    batch: boolean,
    entries?: DeadLetterEntry[],
    keys?: string[],
  ) {
    if (disabled || current.current || !commands.length) return
    const controller = new AbortController()
    current.current = controller
    setPending(true)
    setError('')
    try {
      const target = captureWriteTarget(controller.signal)
      const ready = await prepareWrites(commands, target)
      if (!isWriteTargetCurrent(target)) throw new WriteFailure('unsent', 'targetChanged')
      setApproval({ commands: ready, target, batch, entries, keys })
    } catch (err) {
      if (!controller.signal.aborted) {
        current.current = null
        setError(writeErrorMessage(err, t))
      }
    } finally {
      if (!controller.signal.aborted) setPending(false)
    }
  }

  function cancel() {
    stop()
    setApproval(null)
    setPending(false)
  }

  async function confirm() {
    if (disabled || !current.current || !approval || running.current) return
    const { commands, target, keys } = approval
    const controller = current.current
    running.current = commands
    setApproval(null)
    setPending(true)
    registerWrites(target, commands, keys)
    try {
      for (const command of commands) {
        if (!isWriteTargetCurrent(target)) break
        try {
          const result = await mutateAsync(command)
          if (result?.outcome_unknown !== undefined && result.outcome_unknown !== false)
            throw new WriteFailure('unknown')
          if (result?.success !== true)
            throw new WriteFailure(result?.success === false ? 'rejected' : 'unknown')
          recordWrite(command, 'confirmed')
        } catch (err) {
          const kind = writeFailureKind(err)
          recordWrite(command, kind, err instanceof WriteFailure ? err : new WriteFailure(kind))
          if (kind !== 'rejected') break
        }
      }
    } finally {
      stopWaiting(commands)
      if (current.current === controller) cancel()
    }
  }

  return { approval, pending, error, stage, cancel, confirm }
}
