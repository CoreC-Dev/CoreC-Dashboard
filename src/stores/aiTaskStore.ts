/**
 * stores/aiTaskStore.ts — task records for one-shot AI jobs.
 *
 * Records are keyed by taskId and never rewritten after a terminal state
 * except by markStale (a finished result that belongs to an instance the
 * operator has left). The store holds no network logic: the runner lives in
 * contexts/AiTaskContext, injected by App.
 */
import { create } from 'zustand'
import {
  type AiTaskAnswer,
  type AiTaskRecord,
  type AiTaskRequest,
  MAX_FOLLOW_UPS,
} from '@/types/aiTask'

interface AiTaskStoreState {
  tasks: Record<string, AiTaskRecord>
  create: (request: AiTaskRequest, retainedResult?: unknown) => void
  finish: (taskId: string, result: unknown) => void
  fail: (taskId: string, error: string) => void
  cancel: (taskId: string) => void
  /** A finished result whose instance is no longer active: readable, not usable. */
  markStale: (taskId: string) => void
  /** Spends one follow-up; false when the budget is exhausted or the task is not done. */
  spendFollowUp: (taskId: string) => boolean
  /** Stores one answered follow-up on a finished task. */
  appendAnswer: (taskId: string, answer: AiTaskAnswer) => void
  setFollowUpError: (taskId: string, error: string | null) => void
  remove: (taskId: string) => void
  reset: () => void
}

function now(): string {
  return new Date().toISOString()
}

export const useAiTaskStore = create<AiTaskStoreState>((set, get) => ({
  tasks: {},

  create: (request, retainedResult) =>
    set((s) => {
      const tasks = { ...s.tasks }
      delete tasks[request.taskId]
      const completed = Object.values(tasks).filter(
        (task) => task.state !== 'running' && task.request.instanceId === request.instanceId,
      )
      for (const old of completed.slice(0, Math.max(0, completed.length - 19)))
        delete tasks[old.request.taskId]
      return {
        tasks: {
          ...tasks,
          [request.taskId]: {
            request,
            ...(retainedResult ? { result: retainedResult } : {}),
            state: 'running',
            followUps: 0,
            startedAt: now(),
          },
        },
      }
    }),

  finish: (taskId, result) => {
    const task = get().tasks[taskId]
    // A cancelled task stays cancelled: a late answer must not resurrect it.
    if (task?.state !== 'running') return
    set((s) => ({
      tasks: {
        ...s.tasks,
        [taskId]: { ...task, state: 'done', result, finishedAt: now() },
      },
    }))
  },

  fail: (taskId, error) => {
    const task = get().tasks[taskId]
    if (task?.state !== 'running') return
    set((s) => ({
      tasks: {
        ...s.tasks,
        [taskId]: { ...task, state: 'error', error, finishedAt: now() },
      },
    }))
  },

  cancel: (taskId) => {
    const task = get().tasks[taskId]
    if (task?.state !== 'running') return
    set((s) => ({
      tasks: {
        ...s.tasks,
        [taskId]: { ...task, state: 'cancelled', finishedAt: now() },
      },
    }))
  },

  markStale: (taskId) => {
    const task = get().tasks[taskId]
    if (task?.state !== 'done' && task?.state !== 'error') return
    set((s) => ({
      tasks: {
        ...s.tasks,
        [taskId]: { ...task, state: 'stale' },
      },
    }))
  },

  spendFollowUp: (taskId) => {
    const task = get().tasks[taskId]
    if (task?.state !== 'done' || task.followUps >= MAX_FOLLOW_UPS) return false
    set((s) => ({
      tasks: {
        ...s.tasks,
        [taskId]: { ...task, followUps: task.followUps + 1 },
      },
    }))
    return true
  },

  appendAnswer: (taskId, answer) => {
    const task = get().tasks[taskId]
    if (task?.state !== 'done') return
    set((s) => ({
      tasks: {
        ...s.tasks,
        [taskId]: { ...task, answers: [...(task.answers ?? []), answer], followUpError: null },
      },
    }))
  },

  setFollowUpError: (taskId, error) => {
    const task = get().tasks[taskId]
    if (task?.state !== 'done') return
    set((s) => ({ tasks: { ...s.tasks, [taskId]: { ...task, followUpError: error } } }))
  },

  remove: (taskId) =>
    set((s) => {
      const next = { ...s.tasks }
      delete next[taskId]
      return { tasks: next }
    }),

  reset: () => set({ tasks: {} }),
}))
