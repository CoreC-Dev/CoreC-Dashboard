import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { getActiveConnection, getConnectionGeneration } from '@/api/activeConnection'
import { captureWriteTarget, isWriteTargetCurrent } from '@/api/writeTarget'
import { useModelConsent } from '@/components/ai/useModelConsent'
import { type ConfirmRequest, runTurn } from '@/features/assistant/runtime'
import { assistantTools } from '@/features/assistant/tools'
import { isAbortError } from '@/lib/abort'
import { isSiteWriteAllowed } from '@/stores/assistantStore'
import type { AssistantMessage, AssistantProvider } from '@/types/assistant'

export interface TranscriptEntry {
  role: 'user' | 'assistant'
  text: string
  truncated?: boolean
  unverified?: boolean
  controlReceipt?: boolean
}

interface AssistantState {
  entries: TranscriptEntry[]
  streaming: boolean
  draft: string
  error: string | null
  pending: ConfirmRequest | null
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
  const [text, setText] = useState('')
  const abortRef = useRef<AbortController | null>(null)
  const historyRef = useRef<AssistantMessage[]>([])
  const resolveConfirm = useRef<((ok: boolean) => void) | null>(null)
  const { pendingEgress, answerEgress, authorize } = useModelConsent()
  const generation = getConnectionGeneration()

  const stop = useCallback(() => {
    abortRef.current?.abort()
    abortRef.current = null
    resolveConfirm.current?.(false)
    resolveConfirm.current = null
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
    setText('')
    setState(EMPTY)
  }, [stop])

  useLayoutEffect(() => {
    // A reconnect, provider switch, or write permission change ends this conversation.
    void [instanceId, generation, provider, allowWrite]
    reset()
    return stop
  }, [instanceId, generation, provider, allowWrite, reset, stop])

  const send = useCallback(
    async (input: string) => {
      const trimmed = input.trim()
      if (!trimmed || !provider || abortRef.current) return
      const live = getActiveConnection()
      if (
        !live ||
        (instanceId && live.instanceId !== instanceId) ||
        generation !== getConnectionGeneration()
      )
        return
      const pinnedProvider = {
        ...provider,
        ...(provider.headers ? { headers: { ...provider.headers } } : {}),
      }
      const ctrl = new AbortController()
      abortRef.current = ctrl
      const target = captureWriteTarget(ctrl.signal)
      const current = () => abortRef.current === ctrl && isWriteTargetCurrent(target)
      // Until dispatch the only copy visible to the next user action is the editable
      // composer. Do not mutate the approved provider history while awaiting consent.
      const staged: AssistantMessage[] = [...historyRef.current, { role: 'user', content: trimmed }]
      setText(input)
      setState((s) => ({ ...s, streaming: true, draft: '', error: null }))
      let shown = false
      const showQuestion = () => {
        if (shown || !current()) return
        shown = true
        setText('')
        setState((s) => ({ ...s, entries: [...s.entries, { role: 'user', text: trimmed }] }))
      }
      try {
        const turn = await runTurn(
          pinnedProvider,
          staged,
          assistantTools(allowWrite),
          {
            canWrite: () => current() && allowWrite && isSiteWriteAllowed(),
            onDispatch: showQuestion,
            onDelta: (delta) => {
              if (!current()) return
              setState((s) => ({ ...s, draft: s.draft + delta }))
            },
            confirm: (pending) =>
              new Promise<boolean>((resolve) => {
                resolveConfirm.current = resolve
                setState((s) => ({ ...s, pending }))
              }),
            beforeSend: authorize,
          },
          ctrl.signal,
        )
        if (!current()) return
        showQuestion()
        // An unanswered tool round has not been approved for egress. Neither it
        // nor a failed/cancelled turn can be replayed implicitly in a later request.
        // Only text from recent, completed Q&A pairs is reusable. Tool bodies and
        // control receipts stay local after the question that requested them.
        if (!turn.truncated && !turn.controlReceipt)
          historyRef.current = [
            ...staged,
            { role: 'assistant' as const, content: turn.text },
          ].slice(-8)
        setState((s) => ({
          ...s,
          entries: [
            ...s.entries,
            {
              role: 'assistant',
              text: turn.text,
              truncated: turn.truncated,
              unverified: turn.unverified,
              controlReceipt: turn.controlReceipt,
            },
          ],
        }))
      } catch (err) {
        if (current() && !isAbortError(err)) {
          setState((s) => ({ ...s, error: err instanceof Error ? err.message : String(err) }))
        }
      } finally {
        if (abortRef.current === ctrl) {
          resolveConfirm.current?.(false)
          resolveConfirm.current = null
          abortRef.current = null
          setState((s) => ({ ...s, streaming: false, draft: '', pending: null }))
        }
      }
    },
    [provider, instanceId, generation, allowWrite, authorize],
  )

  return { ...state, text, setText, pendingEgress, send, stop, answerConfirm, answerEgress, reset }
}
