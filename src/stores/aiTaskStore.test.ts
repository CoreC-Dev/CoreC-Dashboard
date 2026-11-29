import { beforeEach, describe, expect, it } from 'vitest'
import { useAiTaskStore } from '@/stores/aiTaskStore'
import { type AiTaskRequest, MAX_FOLLOW_UPS } from '@/types/aiTask'

function request(overrides: Partial<AiTaskRequest> = {}): AiTaskRequest {
  return {
    taskId: 'task-1',
    kind: 'diagnose',
    instanceId: 'inst-a',
    connectionId: 'conn-1',
    target: { kind: 'driver', name: 'plc-1' },
    createdAt: '2026-11-29T05:00:00Z',
    ...overrides,
  }
}

beforeEach(() => {
  useAiTaskStore.getState().reset()
})

describe('aiTaskStore', () => {
  it('creates a running task with a fixed request', () => {
    useAiTaskStore.getState().create(request())
    const task = useAiTaskStore.getState().tasks['task-1']
    expect(task?.state).toBe('running')
    expect(task?.followUps).toBe(0)
    expect(task?.request.target).toEqual({ kind: 'driver', name: 'plc-1' })
  })

  it('finishes a running task exactly once', () => {
    const store = useAiTaskStore.getState()
    store.create(request())
    store.finish('task-1', { ok: true })
    store.finish('task-1', { ok: false })

    const task = useAiTaskStore.getState().tasks['task-1']
    expect(task?.state).toBe('done')
    expect(task?.result).toEqual({ ok: true })
    expect(task?.finishedAt).toBeTruthy()
  })

  it('a cancelled task stays cancelled when a late answer arrives', () => {
    const store = useAiTaskStore.getState()
    store.create(request())
    store.cancel('task-1')
    store.finish('task-1', { late: true })

    const task = useAiTaskStore.getState().tasks['task-1']
    expect(task?.state).toBe('cancelled')
    expect(task?.result).toBeUndefined()
  })

  it('a failed task keeps the error and cannot be finished afterwards', () => {
    const store = useAiTaskStore.getState()
    store.create(request())
    store.fail('task-1', 'provider timeout')
    store.finish('task-1', { ok: true })

    const task = useAiTaskStore.getState().tasks['task-1']
    expect(task?.state).toBe('error')
    expect(task?.error).toBe('provider timeout')
  })

  it('marks only finished tasks stale, never a running one', () => {
    const store = useAiTaskStore.getState()
    store.create(request({ taskId: 'running' }))
    store.markStale('running')
    expect(useAiTaskStore.getState().tasks.running?.state).toBe('running')

    store.create(request({ taskId: 'finished' }))
    store.finish('finished', { ok: true })
    store.markStale('finished')
    expect(useAiTaskStore.getState().tasks.finished?.state).toBe('stale')
  })

  it('caps follow-ups at the documented budget and only on a finished task', () => {
    const store = useAiTaskStore.getState()
    store.create(request())

    // Not done yet: no follow-up may be spent.
    expect(useAiTaskStore.getState().spendFollowUp('task-1')).toBe(false)

    store.finish('task-1', { ok: true })
    for (let i = 0; i < MAX_FOLLOW_UPS; i++) {
      expect(useAiTaskStore.getState().spendFollowUp('task-1')).toBe(true)
    }
    expect(useAiTaskStore.getState().spendFollowUp('task-1')).toBe(false)
    expect(useAiTaskStore.getState().tasks['task-1']?.followUps).toBe(MAX_FOLLOW_UPS)
  })
})
