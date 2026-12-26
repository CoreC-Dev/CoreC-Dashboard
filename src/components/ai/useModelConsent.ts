import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { captureWriteTarget, isWriteTargetCurrent } from '@/api/writeTarget'
import {
  allowHost,
  isHostAllowed,
  type ProviderSendInfo,
  type SendGrant,
  taskDataCategories,
} from '@/lib/aiEgress'

export type ConsentChoice = 'once' | 'remember' | false

/** One dialog and one response per serialized request. No draft or payload is stored here. */
export function useModelConsent() {
  const [pendingEgress, setPending] = useState<{
    target: string
    host: string
    bytes: number
    categories: string[]
    tools?: string[]
    origin?: string
  } | null>(null)
  const reply = useRef<((choice: ConsentChoice) => void) | null>(null)
  const answerEgress = useCallback((choice: ConsentChoice) => reply.current?.(choice), [])
  useLayoutEffect(() => () => answerEgress(false), [answerEgress])

  const authorize = useCallback(
    async (info: ProviderSendInfo & { kind?: string }, signal: AbortSignal): Promise<SendGrant> => {
      signal.throwIfAborted()
      if (!info.external || isHostAllowed(info.host)) return
      if (reply.current) throw new DOMException('Unavailable target', 'AbortError')
      const target = captureWriteTarget(signal)
      return new Promise<SendGrant>((resolve, reject) => {
        const abort = () => finish(false)
        const finish = (choice: ConsentChoice) => {
          signal.removeEventListener('abort', abort)
          reply.current = null
          setPending(null)
          if (!choice || !isWriteTargetCurrent(target)) {
            reject(new DOMException('External request cancelled', 'AbortError'))
            return
          }
          try {
            if (choice === 'remember') allowHost(info.host)
            resolve(choice === 'once' ? 'once' : undefined)
          } catch (error) {
            reject(error)
          }
        }
        reply.current = finish
        signal.addEventListener('abort', abort, { once: true })
        setPending({
          target: target.label,
          host: info.host,
          bytes: info.requestBytes,
          origin: info.origin,
          tools: info.tools,
          categories: info.categories ?? taskDataCategories(info.kind ?? 'assistant-chat'),
        })
      })
    },
    [],
  )
  return { pendingEgress, answerEgress, authorize }
}
