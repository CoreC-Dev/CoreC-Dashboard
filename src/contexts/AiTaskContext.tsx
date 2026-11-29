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
import { useAiTaskStore } from '@/stores/aiTaskStore'
import { type AiTaskRecord, type AiTaskRequest, aiTaskRequestSchema } from '@/types/aiTask'

export type AiTaskRunner = (
  request: AiTaskRequest,
  options: { signal: AbortSignal },
) => Promise<unknown>

/** Answers one follow-up about a finished task; bounded to that task's snapshot. */
export type AiTaskFollower = (
  task: AiTaskRecord,
  question: string,
  options: { signal: AbortSignal },
) => Promise<string>

interface AiTaskContextValue {
  /** Validates, pins the instance and connection, then runs the injected runner. */
  start: (request: AiTaskRequest) => Promise<void>
  /** Aborts the request and marks the task cancelled. */
  cancel: (taskId: string) => void
  /** Asks one follow-up; refuses past the budget or on a non-done task. */
  ask: (taskId: string, question: string) => Promise<void>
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
  const location = useLocation()

  const cancel = useCallback((taskId: string) => {
    controllers.current.get(taskId)?.abort()
    controllers.current.delete(taskId)
    useAiTaskStore.getState().cancel(taskId)
  }, [])

  const ask = useCallback(
    async (taskId: string, question: string) => {
      const store = useAiTaskStore.getState()
      const task = store.tasks[taskId]
      const trimmed = question.trim()
      if (!task || !trimmed) return
      // spendFollowUp enforces both the budget and the done-state requirement.
      if (!store.spendFollowUp(taskId)) return

      const controller = new AbortController()
      controllers.current.set(`ask:${taskId}`, controller)
      try {
        const answer = await followUp(task, trimmed, { signal: controller.signal })
        if (!controller.signal.aborted) {
          useAiTaskStore.getState().appendAnswer(taskId, {
            question: trimmed,
            answer,
            askedAt: new Date().toISOString(),
          })
        }
      } finally {
        controllers.current.delete(`ask:${taskId}`)
      }
    },
    [followUp],
  )

  const start = useCallback(
    async (request: AiTaskRequest) => {
      const parsed = aiTaskRequestSchema.parse(request)
      const active = getActiveConnection()
      if (!active) throw new Error('no active connection to run a task against')
      if (active.instanceId !== parsed.instanceId) {
        throw new Error(
          `task belongs to instance ${parsed.instanceId}, but ${active.instanceId} is active`,
        )
      }

      useAiTaskStore.getState().create(parsed)
      const controller = new AbortController()
      controllers.current.set(parsed.taskId, controller)
      try {
        const result = await runner(parsed, { signal: controller.signal })
        if (!controller.signal.aborted) {
          useAiTaskStore.getState().finish(parsed.taskId, result)
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          useAiTaskStore
            .getState()
            .fail(parsed.taskId, err instanceof Error ? err.message : String(err))
        }
      } finally {
        controllers.current.delete(parsed.taskId)
      }
    },
    [runner],
  )

  // A task is pinned to the instance it was created for. Leaving that instance
  // cancels work in flight and marks finished results stale: the operator is no
  // longer looking at the installation the answer describes.
  useEffect(() => {
    // The route names the instance in view; a task pinned to another one is
    // out of scope the moment the operator navigates away from it.
    const routeInstanceId = location.pathname.split('/')[2] || null
    const activeId = getActiveConnection()?.instanceId ?? routeInstanceId
    const { tasks, cancel: cancelTask, markStale } = useAiTaskStore.getState()
    for (const task of Object.values(tasks)) {
      if (task.request.instanceId === activeId) continue
      if (task.state === 'running') cancelTask(task.request.taskId)
      else markStale(task.request.taskId)
    }
    for (const [taskId, controller] of controllers.current) {
      if (tasks[taskId]?.request.instanceId !== activeId) controller.abort()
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
