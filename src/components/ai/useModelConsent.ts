import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { captureWriteTarget, isWriteTargetCurrent, type WriteTarget } from '@/api/writeTarget'
import {
  ConsentDeclined,
  modelGrantEpoch,
  type ProviderSendInfo,
  type SendGrant,
  taskDataCategories,
} from '@/lib/aiEgress'

export type ConsentChoice = 'once' | 'task' | false

interface Scope {
  target: WriteTarget
  key: string
  categories: Set<string>
  tools: Set<string>
  epoch: number
  until: number
  remaining: number
}
function scopeKey(info: ProviderSendInfo) {
  const parts = [info.providerId, info.endpoint, info.model, info.kind, info.taskId]
  return parts.every(Boolean) && info.categories?.length ? JSON.stringify(parts) : ''
}

function ticket(scope: Scope): SendGrant {
  let used = false
  return {
    consume: () => {
      if (
        used ||
        scope.epoch !== modelGrantEpoch() ||
        scope.remaining <= 0 ||
        !isWriteTargetCurrent(scope.target) ||
        performance.now() >= scope.until
      )
        return false
      used = true
      scope.remaining--
      return true
    },
  }
}

/** One grant at most per mounted task. The site guard includes connection generation and navigation. */
export function useModelConsent() {
  const [pendingEgress, setPending] = useState<{
    target: string
    host: string
    bytes: number
    categories: string[]
    tools?: string[]
    origin?: string
    model?: string
    canGrantTask: boolean
  } | null>(null)
  const scope = useRef<Scope | null>(null)
  const reply = useRef<((choice: ConsentChoice, abort?: boolean) => void) | null>(null)
  const answerEgress = useCallback((choice: ConsentChoice) => reply.current?.(choice), [])
  useLayoutEffect(
    () => () => {
      reply.current?.(false, true)
      scope.current = null
    },
    [],
  )
  const authorize = useCallback(
    async (info: ProviderSendInfo, signal: AbortSignal): Promise<SendGrant> => {
      signal.throwIfAborted()
      if (reply.current) throw new DOMException('Unavailable target', 'AbortError')
      const target = captureWriteTarget(signal)
      const key = scopeKey(info)
      const epoch = modelGrantEpoch()
      const current = scope.current
      const categories = info.categories ?? taskDataCategories(info.kind ?? 'assistant-chat')
      const tools = info.tools ?? []
      if (
        key &&
        current?.key === key &&
        current.epoch === epoch &&
        isWriteTargetCurrent(current.target) &&
        current.remaining > 0 &&
        performance.now() < current.until &&
        categories.every((c) => current.categories.has(c)) &&
        tools.every((t) => current.tools.has(t))
      )
        return ticket(current)
      scope.current = null
      return new Promise<SendGrant>((resolve, reject) => {
        const abort = () => finish(false, true)
        const finish = (choice: ConsentChoice, aborted = false) => {
          signal.removeEventListener('abort', abort)
          reply.current = null
          setPending(null)
          if (aborted || epoch !== modelGrantEpoch() || !isWriteTargetCurrent(target))
            return reject(new DOMException('Model request cancelled', 'AbortError'))
          if (!choice) return reject(new ConsentDeclined())
          const repeat = choice === 'task' && !!key
          const granted = {
            target,
            key,
            categories: new Set(categories),
            tools: new Set(tools),
            epoch,
            until: performance.now() + 300_000,
            remaining: repeat ? 4 : 1,
          }
          if (repeat) scope.current = granted
          resolve(ticket(granted))
        }
        reply.current = finish
        signal.addEventListener('abort', abort, { once: true })
        setPending({
          target: target.label,
          host: info.host,
          origin: info.endpoint ?? info.origin,
          model: info.model,
          bytes: info.requestBytes,
          tools,
          categories,
          canGrantTask: !!key,
        })
      })
    },
    [],
  )
  return { pendingEgress, answerEgress, authorize }
}
