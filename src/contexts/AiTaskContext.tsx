/** Instance-pinned lifecycle for structured AI tasks and their bounded follow-ups. */
import type React from 'react'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef } from 'react'
import { useLocation } from 'react-router-dom'
import { getActiveConnection, getConnectionGeneration } from '@/api/activeConnection'
import { isAbortError } from '@/lib/abort'
import type { ProviderSendInfo, SendGrant } from '@/lib/aiEgress'
import { isDiagnosisSnapshotExpired } from '@/lib/aiTaskSnapshot'
import { loadSelectedProvider } from '@/lib/assistantStorage'
import { useAiTaskStore } from '@/stores/aiTaskStore'
import {
  type AiTaskAnswer,
  type AiTaskKind,
  type AiTaskRecord,
  type AiTaskRequest,
  aiTaskRequestSchema,
  MAX_FOLLOW_UPS,
} from '@/types/aiTask'
import type { AssistantProvider } from '@/types/assistant'
import type { BriefingResult, BriefingSnapshot } from '@/types/briefing'
import type { DiagnosisResult } from '@/types/diagnosis'
import type { DiagnosticsSnapshot } from '@/types/diagnostics'

export interface AiTaskEgressRequest extends ProviderSendInfo {
  taskId: string
  kind: AiTaskKind | 'diagnose-follow-up'
}
export type AiTaskEgressAuthorizer = (
  request: AiTaskEgressRequest,
  signal: AbortSignal,
) => Promise<SendGrant>
export type AiTaskBeforeSend = (info: ProviderSendInfo) => Promise<SendGrant>
export type AiTaskFollowUpOutcome = 'answered' | 'snapshot-expired' | 'ignored'

interface PinnedTaskProvider {
  generation: number
  provider?: AssistantProvider
  authorizeEgress?: AiTaskEgressAuthorizer
}
interface TaskOptions {
  signal: AbortSignal
  provider?: AssistantProvider
  beforeSend?: AiTaskBeforeSend
}
export type AiTaskRunner = (
  request: AiTaskRequest,
  options: TaskOptions & { snapshot?: DiagnosticsSnapshot; briefingSnapshot?: BriefingSnapshot },
) => Promise<unknown>
export type AiTaskFollower = (
  task: AiTaskRecord,
  question: string,
  options: TaskOptions,
) => Promise<AiTaskAnswer['answer']>

interface AiTaskContextValue {
  start: (
    request: AiTaskRequest,
    provider?: AssistantProvider,
    authorizeEgress?: AiTaskEgressAuthorizer,
    retrySnapshot?: boolean,
  ) => Promise<void>
  cancel: (taskId: string) => void
  ask: (
    taskId: string,
    question: string,
    options?: { allowExpiredSnapshot?: boolean; authorizeEgress?: AiTaskEgressAuthorizer },
  ) => Promise<AiTaskFollowUpOutcome>
}
const AiTaskContext = createContext<AiTaskContextValue | null>(null)

export function useAiTask(): AiTaskContextValue {
  const ctx = useContext(AiTaskContext)
  if (!ctx) throw new Error('useAiTask must be used within an AiTaskProvider')
  return ctx
}

function matches(request: AiTaskRequest, generation: number | undefined) {
  const connection = getActiveConnection()
  return (
    generation === getConnectionGeneration() &&
    connection?.instanceId === request.instanceId &&
    connection.baseUrl === request.connectionId
  )
}

export function AiTaskProvider({
  runner,
  followUp,
  children,
}: {
  runner: AiTaskRunner
  followUp: AiTaskFollower
  children: React.ReactNode
}) {
  const controllers = useRef(new Map<string, AbortController>())
  const pinnedTasks = useRef(new Map<string, PinnedTaskProvider>())
  const location = useLocation()

  const cancel = useCallback((taskId: string) => {
    for (const key of [taskId, `ask:${taskId}`]) {
      controllers.current.get(key)?.abort()
      controllers.current.delete(key)
    }
    useAiTaskStore.getState().cancel(taskId)
  }, [])

  const ask = useCallback<AiTaskContextValue['ask']>(
    async (taskId, question, options) => {
      const store = useAiTaskStore.getState()
      const task = store.tasks[taskId]
      const trimmed = question.trim()
      const key = `ask:${taskId}`
      if (
        task?.state !== 'done' ||
        !trimmed ||
        task.followUps >= MAX_FOLLOW_UPS ||
        controllers.current.has(key)
      )
        return 'ignored'
      const pinned = pinnedTasks.current.get(taskId)
      if (!pinned || !matches(task.request, pinned.generation)) {
        store.markStale(taskId)
        return 'ignored'
      }
      const expired = () =>
        task.request.kind === 'diagnose' &&
        !options?.allowExpiredSnapshot &&
        isDiagnosisSnapshotExpired(task.result)
      if (expired()) return 'snapshot-expired'
      store.setFollowUpError(taskId, null)
      const controller = new AbortController()
      const { signal } = controller
      let expiredAtBoundary = false
      let spent = false
      const checkBoundary = (before = true) => {
        signal.throwIfAborted()
        if (!matches(task.request, pinned.generation)) {
          store.markStale(taskId)
          controller.abort()
          signal.throwIfAborted()
        }
        if (before && expired()) {
          expiredAtBoundary = true
          throw new Error('Evidence snapshot expired before sending')
        }
      }
      const beforeSend = async (info: ProviderSendInfo) => {
        checkBoundary()
        const authorize = options?.authorizeEgress ?? pinned.authorizeEgress
        const grant = await authorize?.({ ...info, taskId, kind: 'diagnose-follow-up' }, signal)
        checkBoundary()
        if (spent || !store.spendFollowUp(taskId))
          throw new DOMException('Follow-up limit', 'AbortError')
        spent = true
        return grant
      }
      controllers.current.set(key, controller)
      try {
        const answer = await followUp(task, trimmed, {
          signal,
          provider: pinned.provider,
          beforeSend,
        })
        checkBoundary(false)
        if (!spent && !store.spendFollowUp(taskId)) return 'ignored'
        store.appendAnswer(taskId, { question: trimmed, answer, askedAt: new Date().toISOString() })
        return 'answered'
      } catch (error) {
        if (expiredAtBoundary) return 'snapshot-expired'
        if (!signal.aborted && !isAbortError(error))
          store.setFollowUpError(taskId, error instanceof Error ? error.message : String(error))
        return 'ignored'
      } finally {
        if (controllers.current.get(key) === controller) controllers.current.delete(key)
      }
    },
    [followUp],
  )

  const start = useCallback<AiTaskContextValue['start']>(
    async (request, provider, authorizeEgress, retrySnapshot) => {
      const parsed = aiTaskRequestSchema.parse(request)
      const { taskId, kind } = parsed
      const generation = getConnectionGeneration()
      if (!getActiveConnection()) throw new Error('no active connection to run a task against')
      if (!matches(parsed, generation))
        throw new Error('task connection changed; start a new task against the active instance')
      const store = useAiTaskStore.getState()
      const previous = store.tasks[taskId]
      const prior = retrySnapshot
        ? (previous?.result as DiagnosisResult | BriefingResult | undefined)
        : undefined
      if (
        retrySnapshot &&
        (!prior?.snapshot ||
          (kind !== 'diagnose' && kind !== 'briefing') ||
          (kind === 'briefing') !== 'brief' in prior ||
          previous.request.window?.since !== parsed.window?.since ||
          previous.request.window?.until !== parsed.window?.until ||
          previous.request.instanceId !== parsed.instanceId ||
          previous.request.connectionId !== parsed.connectionId ||
          previous.request.kind !== kind ||
          previous.request.target.kind !== parsed.target.kind ||
          previous.request.target.name !== parsed.target.name ||
          previous.state === 'stale' ||
          pinnedTasks.current.get(taskId)?.generation !== generation)
      ) {
        throw new Error('Cannot reuse observations outside their captured target')
      }
      cancel(taskId)
      const selected = parsed.evidenceOnly ? undefined : (provider ?? loadSelectedProvider())
      const pinned = selected
        ? { ...selected, ...(selected.headers ? { headers: { ...selected.headers } } : {}) }
        : undefined
      pinnedTasks.current.set(taskId, { provider: pinned, authorizeEgress, generation })
      store.create(parsed, prior)
      const retained = useAiTaskStore.getState().tasks
      for (const key of pinnedTasks.current.keys())
        if (!Object.hasOwn(retained, key)) pinnedTasks.current.delete(key)
      const controller = new AbortController()
      const { signal } = controller
      const checkBoundary = () => {
        signal.throwIfAborted()
        if (!matches(parsed, generation)) {
          cancel(taskId)
          signal.throwIfAborted()
        }
      }
      const beforeSend = async (info: ProviderSendInfo) => {
        checkBoundary()
        const grant = await authorizeEgress?.({ ...info, taskId, kind }, signal)
        checkBoundary()
        return grant
      }
      controllers.current.set(taskId, controller)
      try {
        const result = await runner(parsed, {
          signal,
          provider: pinned,
          beforeSend,
          ...(prior
            ? 'brief' in prior
              ? { briefingSnapshot: prior.snapshot }
              : { snapshot: prior.snapshot }
            : {}),
        })
        checkBoundary()
        store.finish(taskId, result)
      } catch (err) {
        if (signal.aborted || controllers.current.get(taskId) !== controller) return
        if (isAbortError(err) || !matches(parsed, generation)) cancel(taskId)
        else store.fail(taskId, err instanceof Error ? err.message : String(err))
      } finally {
        if (controllers.current.get(taskId) === controller) controllers.current.delete(taskId)
      }
    },
    [runner, cancel],
  )

  useEffect(() => {
    const routeInstanceId = location.pathname.split('/')[2] || null
    const { tasks, markStale } = useAiTaskStore.getState()
    for (const { request, state } of Object.values(tasks)) {
      const { taskId } = request
      if (
        request.instanceId === routeInstanceId &&
        matches(request, pinnedTasks.current.get(taskId)?.generation)
      )
        continue
      cancel(taskId)
      if (state !== 'running') markStale(taskId)
      pinnedTasks.current.delete(taskId)
    }
  }, [location.pathname, cancel])

  useEffect(() => {
    const inflight = controllers.current
    return () => {
      for (const controller of inflight.values()) controller.abort()
    }
  }, [])

  const value = useMemo(() => ({ start, cancel, ask }), [start, cancel, ask])
  return <AiTaskContext.Provider value={value}>{children}</AiTaskContext.Provider>
}
