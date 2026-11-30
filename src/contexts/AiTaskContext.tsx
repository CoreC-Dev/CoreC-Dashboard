/**
 * contexts/AiTaskContext.tsx — the one place a page starts an AI task.
 *
 * Pages never talk to a model or to the AI feature module directly: they call
 * start(request) and read the record from the store. App injects the runner, so
 * this context owns lifecycle only — one fixed instance per task, cancellation
 * that actually aborts the request, and invalidation when the operator leaves
 * the instance the task was started for.
 */
import type React from 'react'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef } from 'react'
import { useLocation } from 'react-router-dom'
import { getActiveConnection } from '@/api/activeConnection'
import { isAbortError } from '@/lib/abort'
import type { ProviderSendInfo } from '@/lib/aiEgress'
import { isDiagnosisSnapshotExpired } from '@/lib/aiTaskSnapshot'
import { loadSelectedProvider } from '@/lib/assistantStorage'
import { useAiTaskStore } from '@/stores/aiTaskStore'
import type { AiTaskKind } from '@/types/aiTask'
import { type AiTaskRecord, type AiTaskRequest, aiTaskRequestSchema } from '@/types/aiTask'
import type { AssistantProvider } from '@/types/assistant'

export interface AiTaskEgressRequest extends ProviderSendInfo {
  taskId: string
  kind: AiTaskKind | 'diagnose-follow-up' | 'diagnose-repair'
}

export type AiTaskEgressAuthorizer = (
  request: AiTaskEgressRequest,
  signal: AbortSignal,
) => Promise<void>

export type AiTaskBeforeSend = (info: ProviderSendInfo) => Promise<void>
export type AiTaskFollowUpOutcome = 'answered' | 'snapshot-expired' | 'ignored'

interface PinnedTaskProvider {
  provider?: AssistantProvider
  authorizeEgress?: AiTaskEgressAuthorizer
}

export type AiTaskRunner = (
  request: AiTaskRequest,
  options: { signal: AbortSignal; provider?: AssistantProvider; beforeSend?: AiTaskBeforeSend },
) => Promise<unknown>

/** Answers one follow-up about a finished task; bounded to that task's snapshot. */
export type AiTaskFollower = (
  task: AiTaskRecord,
  question: string,
  options: { signal: AbortSignal; provider?: AssistantProvider; beforeSend?: AiTaskBeforeSend },
) => Promise<string>

interface AiTaskContextValue {
  /** Validates, pins the instance and connection, then runs the injected runner. */
  start: (
    request: AiTaskRequest,
    provider?: AssistantProvider,
    authorizeEgress?: AiTaskEgressAuthorizer,
  ) => Promise<void>
  /** Aborts an in-flight task or follow-up; running tasks become cancelled. */
  cancel: (taskId: string) => void
  /** Asks one follow-up; refuses past the budget or on a non-done task. */
  ask: (
    taskId: string,
    question: string,
    options?: { allowExpiredSnapshot?: boolean },
  ) => Promise<AiTaskFollowUpOutcome>
}

const AiTaskContext = createContext<AiTaskContextValue | null>(null)

export function useAiTask(): AiTaskContextValue {
  const ctx = useContext(AiTaskContext)
  if (!ctx) throw new Error('useAiTask must be used within an AiTaskProvider')
  return ctx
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
    controllers.current.get(taskId)?.abort()
    controllers.current.delete(taskId)
    controllers.current.get(`ask:${taskId}`)?.abort()
    controllers.current.delete(`ask:${taskId}`)
    useAiTaskStore.getState().cancel(taskId)
  }, [])

  const ask = useCallback(
    async (
      taskId: string,
      question: string,
      options?: { allowExpiredSnapshot?: boolean },
    ): Promise<AiTaskFollowUpOutcome> => {
      const store = useAiTaskStore.getState()
      const task = store.tasks[taskId]
      const trimmed = question.trim()
      if (task?.state !== 'done' || !trimmed || controllers.current.has(`ask:${taskId}`))
        return 'ignored'
      const active = getActiveConnection()
      if (
        active?.instanceId !== task.request.instanceId ||
        active.baseUrl !== task.request.connectionId
      ) {
        store.markStale(taskId)
        return 'ignored'
      }
      if (
        task.request.kind === 'diagnose' &&
        !options?.allowExpiredSnapshot &&
        isDiagnosisSnapshotExpired(task.result)
      ) {
        return 'snapshot-expired'
      }
      // spendFollowUp enforces both the budget and the done-state requirement.
      if (!store.spendFollowUp(taskId)) return 'ignored'
      useAiTaskStore.getState().setFollowUpError(taskId, null)

      const controller = new AbortController()
      const pinned = pinnedTasks.current.get(taskId)
      let expiredAtBoundary = false
      const checkBoundary = () => {
        controller.signal.throwIfAborted()
        const connection = getActiveConnection()
        if (
          connection?.instanceId !== task.request.instanceId ||
          connection.baseUrl !== task.request.connectionId
        ) {
          useAiTaskStore.getState().markStale(taskId)
          controller.abort()
          controller.signal.throwIfAborted()
        }
        if (
          task.request.kind === 'diagnose' &&
          !options?.allowExpiredSnapshot &&
          isDiagnosisSnapshotExpired(task.result)
        ) {
          expiredAtBoundary = true
          throw new Error(
            'Evidence snapshot expired before sending; choose captured data or refresh diagnosis.',
          )
        }
      }
      const beforeSend = async (info: ProviderSendInfo) => {
        checkBoundary()
        await pinned?.authorizeEgress?.(
          { ...info, taskId, kind: 'diagnose-follow-up' },
          controller.signal,
        )
        checkBoundary()
      }
      controllers.current.set(`ask:${taskId}`, controller)
      try {
        const answer = await followUp(task, trimmed, {
          signal: controller.signal,
          ...(pinned?.provider ? { provider: pinned.provider } : {}),
          beforeSend,
        })
        const connection = getActiveConnection()
        if (
          connection?.instanceId !== task.request.instanceId ||
          connection.baseUrl !== task.request.connectionId
        ) {
          useAiTaskStore.getState().markStale(taskId)
          controller.abort()
        }
        if (!controller.signal.aborted) {
          useAiTaskStore.getState().appendAnswer(taskId, {
            question: trimmed,
            answer,
            askedAt: new Date().toISOString(),
          })
        }
        return controller.signal.aborted ? 'ignored' : 'answered'
      } catch (error) {
        if (expiredAtBoundary) return 'snapshot-expired'
        if (isAbortError(error)) controller.abort()
        if (!controller.signal.aborted) {
          useAiTaskStore
            .getState()
            .setFollowUpError(taskId, error instanceof Error ? error.message : String(error))
        }
        return 'ignored'
      } finally {
        if (controllers.current.get(`ask:${taskId}`) === controller)
          controllers.current.delete(`ask:${taskId}`)
      }
    },
    [followUp],
  )

  const start = useCallback(
    async (
      request: AiTaskRequest,
      provider?: AssistantProvider,
      authorizeEgress?: AiTaskEgressAuthorizer,
    ) => {
      const parsed = aiTaskRequestSchema.parse(request)
      const active = getActiveConnection()
      if (!active) throw new Error('no active connection to run a task against')
      if (active.instanceId !== parsed.instanceId || active.baseUrl !== parsed.connectionId) {
        throw new Error('task connection changed; start a new task against the active instance')
      }

      cancel(parsed.taskId)
      const selectedProvider = provider ?? loadSelectedProvider()
      const pinnedProvider = selectedProvider
        ? {
            ...selectedProvider,
            ...(selectedProvider.headers ? { headers: { ...selectedProvider.headers } } : {}),
          }
        : undefined
      pinnedTasks.current.set(parsed.taskId, { provider: pinnedProvider, authorizeEgress })
      useAiTaskStore.getState().create(parsed)
      const controller = new AbortController()
      const checkBoundary = () => {
        controller.signal.throwIfAborted()
        const connection = getActiveConnection()
        if (
          connection?.instanceId !== parsed.instanceId ||
          connection.baseUrl !== parsed.connectionId
        ) {
          cancel(parsed.taskId)
          controller.signal.throwIfAborted()
        }
      }
      const beforeSend = async (info: ProviderSendInfo) => {
        checkBoundary()
        await authorizeEgress?.(
          { ...info, taskId: parsed.taskId, kind: parsed.kind },
          controller.signal,
        )
        checkBoundary()
      }
      controllers.current.set(parsed.taskId, controller)
      try {
        const result = await runner(parsed, {
          signal: controller.signal,
          ...(pinnedProvider ? { provider: pinnedProvider } : {}),
          beforeSend,
        })
        checkBoundary()
        if (!controller.signal.aborted) {
          useAiTaskStore.getState().finish(parsed.taskId, result)
        }
      } catch (err) {
        if (
          isAbortError(err) &&
          !controller.signal.aborted &&
          controllers.current.get(parsed.taskId) === controller
        )
          cancel(parsed.taskId)
        if (!controller.signal.aborted) {
          useAiTaskStore
            .getState()
            .fail(parsed.taskId, err instanceof Error ? err.message : String(err))
        }
      } finally {
        if (controllers.current.get(parsed.taskId) === controller)
          controllers.current.delete(parsed.taskId)
      }
    },
    [runner, cancel],
  )

  // A task is pinned to the instance it was created for. Leaving that instance
  // cancels work in flight and marks finished results stale: the operator is no
  // longer looking at the installation the answer describes.
  useEffect(() => {
    // The route names the instance in view; a task pinned to another one is
    // out of scope the moment the operator navigates away from it.
    const routeInstanceId = location.pathname.split('/')[2] || null
    const active = getActiveConnection()
    const { tasks, cancel: cancelTask, markStale } = useAiTaskStore.getState()
    for (const task of Object.values(tasks)) {
      if (
        task.request.instanceId === routeInstanceId &&
        (!active ||
          (task.request.instanceId === active.instanceId &&
            task.request.connectionId === active.baseUrl))
      )
        continue
      if (task.state === 'running') cancelTask(task.request.taskId)
      else markStale(task.request.taskId)
      pinnedTasks.current.delete(task.request.taskId)
    }
    for (const [controllerId, controller] of controllers.current) {
      const taskId = controllerId.startsWith('ask:') ? controllerId.slice(4) : controllerId
      const task = tasks[taskId]
      if (
        task?.request.instanceId !== routeInstanceId ||
        (active &&
          (task?.request.instanceId !== active.instanceId ||
            task?.request.connectionId !== active.baseUrl))
      )
        controller.abort()
    }
  }, [location.pathname])

  // Unmounting the provider (leaving the app shell) aborts everything: an
  // answer that arrives afterwards has nowhere to land.
  useEffect(() => {
    const inflight = controllers.current
    return () => {
      for (const controller of inflight.values()) controller.abort()
    }
  }, [])

  const value = useMemo(() => ({ start, cancel, ask }), [start, cancel, ask])
  return <AiTaskContext.Provider value={value}>{children}</AiTaskContext.Provider>
}
