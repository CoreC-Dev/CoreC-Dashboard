/**
 * features/assistant/useAssistant.ts - the chat box's state machine.
 *
 * Owns the transcript rules (what a refusal looks like, what truncation
 * means). The component renders this state; it never decides whether a call
 * was allowed.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { runTurn } from '@/features/assistant/runtime'
import { assistantTools } from '@/features/assistant/tools'
import { isAbortError } from '@/lib/abort'
import type { ProviderSendInfo } from '@/lib/aiEgress'
import { allowHost, isHostAllowed } from '@/lib/aiEgress'
import type { AssistantMessage, AssistantProvider } from '@/types/assistant'

export interface TranscriptEntry {
  role: 'user' | 'assistant'
  text: string
  /** Tool calls that ran during this assistant turn, for the card list. */
  tools?: { name: string; summary: string; failed: boolean }[]
  /** Set when the step budget cut tool calling off. */
  truncated?: boolean
}

export interface PendingConfirm {
  toolName: string
  args: Record<string, unknown>
  description: string
}

interface AssistantState {
  entries: TranscriptEntry[]
  streaming: boolean
  draft: string
  error: string | null
  pending: PendingConfirm | null
}

const EMPTY: AssistantState = {
  entries: [],
  streaming: false,
  draft: '',
  error: null,
  pending: null,
}

export function useAssistant(
  provider: AssistantProvider | null,
  allowWrite: boolean,
  instanceId?: string,
) {
  const [state, setState] = useState<AssistantState>(EMPTY)
  const abortRef = useRef<AbortController | null>(null)
  // The provider transcript accumulates across turns; a ref keeps it out of
  // the render path and lets send/stop stay stable callbacks.
  const historyRef = useRef<AssistantMessage[]>([])
  const resolveConfirm = useRef<((ok: boolean) => void) | null>(null)
  const resolveEgress = useRef<((approved: boolean) => void) | null>(null)
  const [pendingEgress, setPendingEgress] = useState<{ host: string; bytes: number } | null>(null)
  const authorizeSend = useCallback((info: ProviderSendInfo, signal: AbortSignal) => {
    if (!info.external || isHostAllowed(info.host)) return Promise.resolve()
    return new Promise<void>((resolve, reject) => {
      if (signal.aborted) {
        reject(new DOMException('Request cancelled', 'AbortError'))
        return
      }
      const finish = (approved: boolean) => {
        signal.removeEventListener('abort', onAbort)
        resolveEgress.current = null
        setPendingEgress(null)
        if (!approved) {
          reject(new DOMException('External request cancelled', 'AbortError'))
          return
        }
        try {
          allowHost(info.host)
          resolve()
        } catch (error) {
          reject(error)
        }
      }
      const onAbort = () => finish(false)
      resolveEgress.current = (approved) => finish(approved)
      setPendingEgress({ host: info.host, bytes: info.requestBytes })
      signal.addEventListener('abort', onAbort, { once: true })
    })
  }, [])
  const answerEgress = useCallback((approved: boolean) => {
    if (!approved) {
      abortRef.current?.abort()
      return
    }
    resolveEgress.current?.(true)
  }, [])

  const send = useCallback(
    async (text: string) => {
      const trimmed = text.trim()
      if (!trimmed || !provider || abortRef.current) return
      const pinnedProvider = {
        ...provider,
        ...(provider.headers ? { headers: { ...provider.headers } } : {}),
      }

      const userEntry: TranscriptEntry = { role: 'user', text: trimmed }
      setState((s) => ({
        ...s,
        entries: [...s.entries, userEntry],
        streaming: true,
        draft: '',
        error: null,
      }))
      historyRef.current = [...historyRef.current, { role: 'user', content: trimmed }]

      const ctrl = new AbortController()
      abortRef.current = ctrl
      let assistantText = ''

      try {
        const tools = assistantTools(allowWrite)
        const turn = await runTurn(
          pinnedProvider,
          historyRef.current,
          tools,
          {
            onDelta: (delta) => {
              if (ctrl.signal.aborted || abortRef.current !== ctrl) return
              assistantText += delta
              setState((s) => ({ ...s, draft: assistantText }))
            },
            confirm: (req) =>
              new Promise<boolean>((resolve) => {
                resolveConfirm.current = resolve
                setState((s) => ({
                  ...s,
                  pending: {
                    toolName: req.tool.name,
                    args: req.args,
                    description: req.tool.description,
                  },
                }))
              }),
            beforeSend: authorizeSend,
          },
          ctrl.signal,
        )

        if (abortRef.current !== ctrl) return
        if (ctrl.signal.aborted) {
          setState((s) => ({ ...s, streaming: false, draft: '', pending: null }))
          return
        }

        // Carry the turn's messages forward so the next turn is conversational.
        for (const m of turn.messages) historyRef.current.push(m)

        // One card per tool round; the payload itself stays with the model.
        const cards = turn.messages
          .filter((m) => m.role === 'tool')
          .map((m) => ({
            name: m.toolName ?? 'tool',
            summary: m.toolError ?? summarizePayload(m.content),
            failed: Boolean(m.toolError),
          }))

        setState((s) => ({
          entries: [
            ...s.entries,
            {
              role: 'assistant',
              text: assistantText,
              ...(cards.length > 0 ? { tools: cards } : {}),
              ...(turn.truncated ? { truncated: true } : {}),
            },
          ],
          streaming: false,
          draft: '',
          error: null,
          pending: null,
        }))
      } catch (err) {
        if (abortRef.current !== ctrl) return
        if (ctrl.signal.aborted || isAbortError(err)) {
          setState((s) => ({ ...s, streaming: false, draft: '', pending: null }))
        } else {
          setState((s) => ({
            ...s,
            streaming: false,
            draft: '',
            pending: null,
            error: err instanceof Error ? err.message : String(err),
          }))
        }
      } finally {
        if (abortRef.current === ctrl) abortRef.current = null
      }
    },
    [provider, allowWrite, authorizeSend],
  )

  const stop = useCallback(() => {
    abortRef.current?.abort()
    abortRef.current = null
    resolveConfirm.current?.(false)
    resolveConfirm.current = null
    resolveEgress.current?.(false)
    setPendingEgress(null)
    setState((s) => ({ ...s, streaming: false, draft: '', pending: null }))
  }, [])

  const answerConfirm = useCallback((ok: boolean) => {
    resolveConfirm.current?.(ok)
    resolveConfirm.current = null
    setState((s) => ({ ...s, pending: null }))
  }, [])

  const reset = useCallback(() => {
    stop()
    historyRef.current = []
    setState(EMPTY)
  }, [stop])

  useEffect(() => {
    // The instance identity is part of the conversation's scope, not its text.
    void instanceId
    reset()
  }, [instanceId, reset])

  useEffect(
    () => () => {
      abortRef.current?.abort()
      resolveConfirm.current?.(false)
      resolveConfirm.current = null
    },
    [],
  )

  return { ...state, pendingEgress, send, stop, answerConfirm, answerEgress, reset }
}

/**
 * summarizePayload produces the one-line card text for a tool answer; the
 * full payload stays in the model transcript.
 */
function summarizePayload(content: string): string {
  const flat = content.replace(/\s+/g, ' ').trim()
  return flat.length <= 120 ? flat : `${flat.slice(0, 117)}...`
}
