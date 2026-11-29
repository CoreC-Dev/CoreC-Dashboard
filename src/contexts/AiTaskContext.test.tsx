// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useEffect } from 'react'
import { MemoryRouter, useNavigate } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setActiveConnection } from '@/api/activeConnection'
import {
  type AiTaskFollower,
  AiTaskProvider,
  type AiTaskRunner,
  useAiTask,
} from '@/contexts/AiTaskContext'
import { useAiTaskStore } from '@/stores/aiTaskStore'
import type { AiTaskRequest } from '@/types/aiTask'
import { MAX_FOLLOW_UPS } from '@/types/aiTask'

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

function setConnection(instanceId: string) {
  setActiveConnection({
    instanceId,
    baseUrl: 'http://127.0.0.1:8080',
    secret: 'sekrit',
  })
}

let api: ReturnType<typeof useAiTask> | null = null

function Harness() {
  const value = useAiTask()
  useEffect(() => {
    api = value
  }, [value])
  return null
}

function Nav() {
  const navigate = useNavigate()
  return (
    <button type="button" onClick={() => navigate('/corec/inst-b/monitor')}>
      go
    </button>
  )
}

function renderProvider(
  runner: AiTaskRunner,
  followUp: AiTaskFollower = async () => 'answer',
  path = '/corec/inst-a/monitor',
) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AiTaskProvider runner={runner} followUp={followUp}>
        <Harness />
        <Nav />
      </AiTaskProvider>
    </MemoryRouter>,
  )
}

beforeEach(() => {
  useAiTaskStore.getState().reset()
  api = null
  setConnection('inst-a')
})

afterEach(() => {
  cleanup()
  setActiveConnection(null)
  vi.restoreAllMocks()
})

describe('AiTaskProvider', () => {
  it('refuses to start without an active connection', async () => {
    setActiveConnection(null)
    renderProvider(async () => ({ ok: true }))
    await expect(api?.start(request())).rejects.toThrow(/no active connection/)
    expect(useAiTaskStore.getState().tasks['task-1']).toBeUndefined()
  })

  it('refuses a request pinned to a different instance than the active one', async () => {
    renderProvider(async () => ({ ok: true }))
    await expect(api?.start(request({ instanceId: 'inst-b' }))).rejects.toThrow(/inst-b/)
    expect(useAiTaskStore.getState().tasks['task-1']).toBeUndefined()
  })

  it('runs the injected runner and records the result', async () => {
    const runner = vi.fn(async () => ({ summary: 'no data path' }))
    renderProvider(runner)

    await act(async () => {
      await api?.start(request())
    })

    expect(runner).toHaveBeenCalledTimes(1)
    const task = useAiTaskStore.getState().tasks['task-1']
    expect(task?.state).toBe('done')
    expect(task?.result).toEqual({ summary: 'no data path' })
  })

  it('records a runner failure with its message', async () => {
    renderProvider(async () => {
      throw new Error('provider returned 429')
    })

    await act(async () => {
      await api?.start(request())
    })

    const task = useAiTaskStore.getState().tasks['task-1']
    expect(task?.state).toBe('error')
    expect(task?.error).toBe('provider returned 429')
  })

  it('cancel aborts the request and marks the task cancelled', async () => {
    const seen: { signal: AbortSignal | null } = { signal: null }
    let rejectRunner: ((err: Error) => void) | null = null
    const runner: AiTaskRunner = (_req, { signal }) => {
      seen.signal = signal
      return new Promise((_resolve, reject) => {
        rejectRunner = reject
        signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
      })
    }
    renderProvider(runner)

    act(() => {
      void api?.start(request())
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(seen.signal?.aborted).toBe(false)

    act(() => {
      api?.cancel('task-1')
    })
    expect(seen.signal?.aborted).toBe(true)
    expect(useAiTaskStore.getState().tasks['task-1']?.state).toBe('cancelled')

    await act(async () => {
      rejectRunner?.(new Error('late failure'))
      await Promise.resolve()
    })
    // A late rejection must not turn a cancelled task into an error.
    expect(useAiTaskStore.getState().tasks['task-1']?.state).toBe('cancelled')
  })

  it('marks a finished result stale after the operator leaves its instance', async () => {
    renderProvider(async () => ({ ok: true }))

    await act(async () => {
      await api?.start(request())
    })
    expect(useAiTaskStore.getState().tasks['task-1']?.state).toBe('done')

    // Leaving inst-a for inst-b: the result no longer describes what is on screen.
    setConnection('inst-b')
    fireEvent.click(screen.getByRole('button', { name: 'go' }))

    expect(useAiTaskStore.getState().tasks['task-1']?.state).toBe('stale')
  })

  it('cancels a running task after the operator leaves its instance', async () => {
    const runner: AiTaskRunner = (_req, { signal }) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
      })
    renderProvider(runner)

    act(() => {
      void api?.start(request())
    })
    await act(async () => {
      await Promise.resolve()
    })

    setConnection('inst-b')
    fireEvent.click(screen.getByRole('button', { name: 'go' }))

    expect(useAiTaskStore.getState().tasks['task-1']?.state).toBe('cancelled')
  })

  it('answers a follow-up and records it on the task', async () => {
    const followUp = vi.fn(async () => 'the switch port is down')
    renderProvider(async () => ({ ok: true }), followUp)

    await act(async () => {
      await api?.start(request())
    })
    await act(async () => {
      await api?.ask('task-1', 'is the cable the problem?')
    })

    const task = useAiTaskStore.getState().tasks['task-1']
    expect(followUp).toHaveBeenCalledTimes(1)
    expect(task?.followUps).toBe(1)
    expect(task?.answers?.[0]).toMatchObject({
      question: 'is the cable the problem?',
      answer: 'the switch port is down',
    })
  })

  it('refuses a follow-up past the budget and on a task that is not done', async () => {
    const followUp = vi.fn(async () => 'answer')
    renderProvider(async () => ({ ok: true }), followUp)

    // Not started: nothing to follow up on.
    await act(async () => {
      await api?.ask('missing', 'hello?')
    })
    expect(followUp).not.toHaveBeenCalled()

    await act(async () => {
      await api?.start(request())
    })
    for (let i = 0; i < MAX_FOLLOW_UPS + 1; i++) {
      await act(async () => {
        await api?.ask('task-1', `question ${i}`)
      })
    }
    expect(followUp).toHaveBeenCalledTimes(MAX_FOLLOW_UPS)
  })
})
