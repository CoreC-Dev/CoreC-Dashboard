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
import { MAX_FOLLOW_UPS, SNAPSHOT_MAX_AGE_MS } from '@/types/aiTask'
import type { AssistantProvider } from '@/types/assistant'

function diagnosisResult(age = 0) {
  return {
    diagnosis: {
      summary: 'observed error',
      facts: [],
      hypotheses: [],
      missing_evidence: [],
      next_steps: [],
    },
    snapshot: {
      captured_at: new Date(Date.now() - age).toISOString(),
      schema_version: '1',
      subjects: [],
      evidence: [],
      unavailable: [],
      truncated: false,
    },
    unsupportedFacts: 0,
  }
}

function request(overrides: Partial<AiTaskRequest> = {}): AiTaskRequest {
  return {
    taskId: 'task-1',
    kind: 'diagnose',
    instanceId: 'inst-a',
    connectionId: 'http://127.0.0.1:8080',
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
  vi.useRealTimers()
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
    await expect(api?.start(request({ instanceId: 'inst-b' }))).rejects.toThrow(
      /connection changed/,
    )
    expect(useAiTaskStore.getState().tasks['task-1']).toBeUndefined()
  })

  it('blocks a reconnected target during consent even if its id and URL are unchanged', async () => {
    const sent = vi.fn()
    renderProvider(async (_req, options) => {
      await options.beforeSend?.({ host: 'provider.example', external: true, requestBytes: 125 })
      sent()
      return diagnosisResult()
    })
    await act(async () => {
      await api?.start(request(), undefined, async () => {
        setConnection('inst-a')
        return 'once'
      })
    })
    expect(sent).not.toHaveBeenCalled()
    expect(useAiTaskStore.getState().tasks['task-1'].state).toBe('cancelled')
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

  it('does not let an aborted old runner cancel a replacement run with the same task id', async () => {
    let calls = 0
    const runner: AiTaskRunner = async (_request, { signal }) => {
      calls++
      if (calls === 1)
        return new Promise((_resolve, reject) =>
          signal.addEventListener(
            'abort',
            () => reject(new DOMException('cancelled', 'AbortError')),
            { once: true },
          ),
        )
      await Promise.resolve()
      return diagnosisResult()
    }
    renderProvider(runner)
    let first: Promise<void> | undefined
    act(() => {
      first = api?.start(request())
    })
    await act(async () => {
      await api?.start(request())
      await first
    })
    expect(useAiTaskStore.getState().tasks['task-1']?.state).toBe('done')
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
    renderProvider(async () => diagnosisResult(), followUp)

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
    renderProvider(async () => diagnosisResult(), followUp)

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

  it('requires an explicit old-snapshot choice before spending or sending a follow-up', async () => {
    const followUp = vi.fn(async () => 'answer')
    renderProvider(async () => diagnosisResult(SNAPSHOT_MAX_AGE_MS + 1), followUp)
    await act(async () => {
      await api?.start(request())
    })
    await act(async () => {
      expect(await api?.ask('task-1', 'why?')).toBe('snapshot-expired')
    })
    expect(followUp).not.toHaveBeenCalled()
    expect(useAiTaskStore.getState().tasks['task-1']?.followUps).toBe(0)
    await act(async () => {
      await api?.ask('task-1', 'why?', { allowExpiredSnapshot: true })
    })
    expect(followUp).toHaveBeenCalledTimes(1)
  })

  it('rechecks snapshot age after an asynchronous send authorization', async () => {
    vi.useFakeTimers()
    const sent = vi.fn()
    const followUp: AiTaskFollower = async (_task, _question, options) => {
      await options.beforeSend?.({ host: 'model.test', external: true, requestBytes: 123 })
      sent()
      return 'answer'
    }
    renderProvider(async () => diagnosisResult(), followUp)
    await act(async () => {
      await api?.start(request(), undefined, async () => {
        vi.setSystemTime(Date.now() + SNAPSHOT_MAX_AGE_MS + 1)
        return undefined
      })
      expect(await api?.ask('task-1', 'why?')).toBe('snapshot-expired')
    })
    expect(sent).not.toHaveBeenCalled()
  })

  it('pins the provider and clones headers for the original task and its follow-up', async () => {
    const provider: AssistantProvider = {
      name: 'original',
      baseUrl: 'http://127.0.0.1/v1',
      model: 'original',
      headers: { 'X-Test': 'original' },
    }
    const runner = vi.fn<AiTaskRunner>(async () => diagnosisResult())
    const followUp = vi.fn<AiTaskFollower>(async () => 'answer')
    renderProvider(runner, followUp)
    await act(async () => {
      await api?.start(request(), provider)
    })
    provider.baseUrl = 'https://different.test/v1'
    provider.headers!['X-Test'] = 'changed'
    await act(async () => {
      await api?.ask('task-1', 'why?')
    })
    expect(runner.mock.calls[0]?.[1]).toMatchObject({
      provider: { baseUrl: 'http://127.0.0.1/v1', headers: { 'X-Test': 'original' } },
    })
    expect(followUp.mock.calls[0]?.[2]).toMatchObject({
      provider: { baseUrl: 'http://127.0.0.1/v1', headers: { 'X-Test': 'original' } },
    })
  })

  it('aborts a pending follow-up on cancel, instance switch, and provider unmount', async () => {
    let signal: AbortSignal | undefined
    const followUp: AiTaskFollower = async (_task, _question, options) => {
      signal = options.signal
      return new Promise((_resolve, reject) =>
        options.signal.addEventListener(
          'abort',
          () => reject(new DOMException('cancelled', 'AbortError')),
          { once: true },
        ),
      )
    }
    const view = renderProvider(async () => diagnosisResult(), followUp)
    await act(async () => {
      await api?.start(request())
    })
    let pending: Promise<unknown> | undefined
    act(() => {
      pending = api?.ask('task-1', 'why?')
    })
    act(() => {
      api?.cancel('task-1')
    })
    expect(signal?.aborted).toBe(true)
    await act(async () => {
      await pending
    })
    act(() => {
      pending = api?.ask('task-1', 'why again?')
    })
    setConnection('inst-b')
    fireEvent.click(screen.getByRole('button', { name: 'go' }))
    expect(signal?.aborted).toBe(true)
    await act(async () => {
      await pending
    })
    expect(useAiTaskStore.getState().tasks['task-1']?.answers).toBeUndefined()
    expect(useAiTaskStore.getState().tasks['task-1']?.state).toBe('stale')
    setConnection('inst-b')
    await act(async () => {
      await api?.start(request({ instanceId: 'inst-b', taskId: 'task-2' }))
    })
    act(() => {
      pending = api?.ask('task-2', 'why?')
    })
    view.unmount()
    expect(signal?.aborted).toBe(true)
    await act(async () => {
      await pending
    })
  })
})
