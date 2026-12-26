import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useWriteTag } from '@/api/hooks'
import { prepareWrite, writePreview } from '@/api/writePreview'
import { assertCurrentTarget, captureWriteTarget, type WriteTarget } from '@/api/writeTarget'
import {
  validateValue,
  WriteFailure,
  writeErrorMessage,
  writeFailureKind,
} from '@/lib/writeValidation'
import { useConnectionStore } from '@/stores/connectionStore'
import { pushToast } from '@/stores/toastStore'
import type { DataPoint, WriteCommand } from '@/types/models'

interface WriteSession {
  point: DataPoint
  target: WriteTarget
  controller: AbortController
}

interface WriteResult {
  command: WriteCommand
  kind: 'confirmed' | 'rejected' | 'unknown'
  message: string
}

/** A session owns both the preview and the permission to submit it once. */
export function useTagWrite(instanceId: string | undefined) {
  const { t } = useTranslation()
  const mutation = useWriteTag()
  const [session, setSession] = useState<WriteSession | null>(null)
  const active = useRef<WriteSession | null>(null)
  const [writeValue, setValue] = useState('')
  const [inputError, setInputError] = useState<string | null>(null)
  const [writeError, setWriteError] = useState<string | null>(null)
  const [result, setResult] = useState<WriteResult | null>(null)
  const [prepared, setPrepared] = useState<WriteCommand | null>(null)
  const approval = useRef<WriteCommand | null>(null)
  const busy = useRef(false)
  const [pending, setPending] = useState<'checking' | 'sending' | null>(null)

  const abandon = useCallback(() => {
    active.current?.controller.abort()
    active.current = null
    approval.current = null
    busy.current = false
  }, [])
  useLayoutEffect(() => abandon, [abandon])

  const reset = useCallback(() => {
    abandon()
    setSession(null)
    setValue('')
    setPrepared(null)
    setPending(null)
    setInputError(null)
    setWriteError(null)
  }, [abandon])

  const openWrite = useCallback(
    (point: DataPoint) => {
      if (active.current) return
      const controller = new AbortController()
      try {
        const target = captureWriteTarget(controller.signal)
        if (target.instanceId !== instanceId || !useConnectionStore.getState().isConnected) {
          throw new WriteFailure('unsent', 'targetChanged')
        }
        assertCurrentTarget(target)
        const next = { point, target, controller }
        active.current = next
        setSession(next)
        setResult(null)
        setValue(point.value == null || point.type === 'bool' ? '' : String(point.value))
      } catch (error) {
        controller.abort()
        pushToast({ kind: 'error', title: writeErrorMessage(error, t) })
      }
    },
    [instanceId, t],
  )

  const setWriteValue = (value: string) => {
    if (busy.current || approval.current) return
    setInputError(null)
    setWriteError(null)
    if (result?.kind === 'rejected') setResult(null)
    setValue(value)
  }

  const previewWrite = async () => {
    if (
      !session ||
      session !== active.current ||
      busy.current ||
      approval.current ||
      result?.kind === 'unknown'
    )
      return
    const { point, target } = session
    const invalid = !writeValue.length
      ? t('tags.enterValue')
      : validateValue(writeValue, point.type, t)
    setInputError(invalid)
    if (invalid) return
    setWriteError(null)
    setResult(null)
    busy.current = true
    setPending('checking')
    try {
      assertCurrentTarget(target)
      const command = await prepareWrite(
        {
          driver: point.driver,
          device: point.device || undefined,
          tag: point.tag,
          type: point.type,
          value: writeValue,
          raw: false,
        },
        target,
      )
      if (active.current !== session) return
      assertCurrentTarget(target)
      approval.current = command
      setPrepared(command)
    } catch (error) {
      if (active.current === session) setWriteError(writeErrorMessage(error, t))
    } finally {
      if (active.current === session) {
        busy.current = false
        setPending(null)
      }
    }
  }

  const cancelPreview = () => {
    if (busy.current) return
    approval.current = null
    setPrepared(null)
  }

  const confirmWrite = async () => {
    if (
      !session ||
      session !== active.current ||
      busy.current ||
      !prepared ||
      approval.current !== prepared
    )
      return
    approval.current = null
    busy.current = true
    setPending('sending')
    try {
      assertCurrentTarget(session.target)
      const ack = await mutation.mutateAsync(prepared)
      if (session !== active.current) return
      if (ack?.success === false) throw new WriteFailure('rejected', 'invalidCommand', ack.error)
      if (ack?.success !== true || ack.error) throw new WriteFailure('unknown')
      const message = t('write.driverConfirmed')
      setResult({ kind: 'confirmed', command: prepared, message })
      reset()
    } catch (error) {
      if (session !== active.current) return
      const kind = writeFailureKind(error)
      const message = writeErrorMessage(error, t)
      if (kind === 'unsent') setWriteError(message)
      else setResult({ kind, message, command: prepared })
      setPrepared(null)
    } finally {
      if (active.current === session) {
        busy.current = false
        setPending(null)
      }
    }
  }

  return {
    selectedTagForWrite: session?.point ?? null,
    targetLabel: session?.target.label,
    current: (prepared && writePreview(prepared)?.destination.current) || session?.point,
    writeValue,
    setWriteValue,
    inputError,
    writeError,
    result,
    prepared,
    pending,
    openWrite,
    closeWrite: reset,
    previewWrite,
    cancelPreview,
    confirmWrite,
  }
}
