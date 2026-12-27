// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setActiveConnection } from '@/api/activeConnection'
import { useToolReceipts } from '@/features/assistant/toolReceipts'
import { useAssistant } from '@/features/assistant/useAssistant'
import { loadEgressLog, revokeModelGrants } from '@/lib/aiEgress'
import { useAssistantStore } from '@/stores/assistantStore'
import { useConnectionStore } from '@/stores/connectionStore'

const remote = { id: 'm1', name: 'remote', baseUrl: 'https://llm.example/v1', model: 'm' }
const local = { ...remote, baseUrl: 'http://127.0.0.1/v1' }
const live = {
  instanceId: 'alpha',
  baseUrl: 'http://corec.test',
  secret: 'private-instance-secret',
  useProxy: 'direct' as const,
}
const fetchMock = vi.fn<typeof fetch>()
function completion(delta: object) {
  const body = JSON.stringify({ choices: [{ delta }] })
  return new Response(`data: ${body}\n\ndata: [DONE]\n\n`)
}
function call(name: string, args: object) {
  return completion({
    tool_calls: [{ id: 'call', index: 0, function: { name, arguments: JSON.stringify(args) } }],
  })
}
function body(index: number) {
  return JSON.parse(String(fetchMock.mock.calls[index][1]?.body)) as {
    messages: { role: string; content: string }[]
  }
}

beforeEach(() => {
  localStorage.clear()
  setActiveConnection(live)
  useConnectionStore.getState().setConnected(true)
  useAssistantStore.getState().setAllowWrite(true)
  useAssistantStore.getState().setSiteAllowWrite(true)
  vi.stubGlobal('fetch', fetchMock.mockReset())
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  setActiveConnection(null)
  useConnectionStore.getState().setConnected(false)
})

describe('chat consent and the actual serialized request', () => {
  it('restores cancelled text only in the composer; a one-time grant, failure and revoked host never replay it', async () => {
    const { result } = renderHook(() => useAssistant(remote, false, 'alpha'))
    const send = async (message: string, choice: 'once' | 'task' | false) => {
      let turn: Promise<void> | undefined
      act(() => {
        turn = result.current.send(message)
      })
      await waitFor(() => expect(result.current.pendingEgress?.host).toBe('llm.example'))
      const info = result.current.pendingEgress
      expect(info?.target).toContain('alpha')
      expect(info?.categories).toEqual(['conversation', 'tool_schemas'])
      await act(async () => {
        result.current.answerEgress(choice)
        await turn
      })
      return info?.bytes
    }
    await send('A-取消', false)
    expect(result.current.text).toBe('A-取消')
    expect(result.current.entries).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
    expect(loadEgressLog()).toMatchObject([{ status: 'declined' }])
    fetchMock.mockResolvedValueOnce(completion({ content: 'Answer B' }))
    const bytes = await send('B-确认', 'once')
    expect(loadEgressLog()[0].status).toBe('completed')
    expect(bytes).toBe(
      new TextEncoder().encode(String(fetchMock.mock.calls[0][1]?.body)).byteLength,
    )
    expect(body(0).messages.filter((m) => m.role === 'user')).toEqual([
      { role: 'user', content: 'B-确认' },
    ])
    fetchMock.mockRejectedValueOnce(new Error('offline'))
    await send('C-failed', 'task')
    expect(loadEgressLog()[0].status).toBe('failed')
    expect(JSON.stringify(loadEgressLog())).not.toMatch(/C-failed|A-取消|B-确认|Answer B/)
    revokeModelGrants()
    fetchMock.mockResolvedValueOnce(completion({ content: 'Answer D' }))
    await send('D', 'once')
    expect(
      body(2)
        .messages.filter((m) => m.role === 'user')
        .map((m) => m.content),
    ).toEqual(['B-确认', 'D'])
  })

  it('gates tool results separately and never forwards an unapproved read in later history', async () => {
    const { result } = renderHook(() => useAssistant(remote, false))
    fetchMock
      .mockResolvedValueOnce(call('list_drivers', {}))
      .mockResolvedValueOnce(Response.json({ drivers: [{ name: 'sensitive-driver' }] }))
    let turn: Promise<void> | undefined
    act(() => {
      turn = result.current.send('inspect')
    })
    await waitFor(() => expect(result.current.pendingEgress).toBeTruthy())
    act(() => result.current.answerEgress('once'))
    await waitFor(() => expect(result.current.pendingEgress?.tools).toEqual(['list_drivers']))
    expect(result.current.pendingEgress?.categories).toContain('tool_results')
    expect(fetchMock).toHaveBeenCalledTimes(2)
    await act(async () => {
      result.current.answerEgress(false)
      await turn
    })
    fetchMock.mockResolvedValueOnce(completion({ content: 'different' }))
    act(() => {
      turn = result.current.send('something else')
    })
    await waitFor(() => expect(result.current.pendingEgress?.tools).toEqual([]))
    await act(async () => {
      result.current.answerEgress('once')
      await turn
    })
    expect(JSON.stringify(body(2))).not.toContain('sensitive-driver')
  })
})

function driverChecks(name: string, paused: boolean, revision = 'rev1') {
  return fetchMock
    .mockResolvedValueOnce(
      Response.json({ name, state: 2, type: 'modbus', write_revision: revision }),
    )
    .mockResolvedValueOnce(Response.json({ paused: paused ? [name] : [] }))
}
async function approveLocal(panel: {
  result: { current: { chat: ReturnType<typeof useAssistant> } }
}) {
  await waitFor(() => expect(panel.result.current.chat.pendingEgress?.host).toBe('127.0.0.1'))
  expect(fetchMock).not.toHaveBeenCalled()
  act(() => panel.result.current.chat.answerEgress('once'))
}

describe('independent tool receipts', () => {
  it('ends after one control and preserves its receipt on clear and reopen', async () => {
    const panel = renderHook(() => ({
      chat: useAssistant(local, true),
      receipts: useToolReceipts(),
    }))
    fetchMock.mockResolvedValueOnce(call('pause_driver', { name: 'plc' }))
    driverChecks('plc', false)
    driverChecks('plc', false).mockResolvedValueOnce(new Response(null, { status: 204 }))
    let pending: Promise<void> | undefined
    act(() => {
      pending = panel.result.current.chat.send('pause')
    })
    await approveLocal(panel)
    await waitFor(() => expect(panel.result.current.chat.pending?.target).toContain('alpha'))
    expect(panel.result.current.chat.pending?.review).toMatchObject({
      name: 'plc',
      paused: false,
      write_revision: 'rev1',
    })
    expect(fetchMock).toHaveBeenCalledTimes(3)
    await act(async () => {
      panel.result.current.chat.answerConfirm(true)
      await pending
    })
    const receipt = panel.result.current.receipts[0]
    expect(receipt.status).toBe('executed')
    expect(fetchMock).toHaveBeenCalledTimes(6)
    expect(panel.result.current.chat.entries.at(-1)?.controlReceipt).toBe(true)
    act(() => panel.result.current.chat.reset())
    panel.unmount()
    const again = renderHook(() => useToolReceipts())
    expect(again.result.current[0]).toEqual(receipt)
    setActiveConnection({ ...live, baseUrl: 'http://other.test' })
    again.rerender()
    expect(again.result.current).toEqual([])
  })

  it('labels stopped in-flight writes unknown, then records a late acknowledgement under the original scope', async () => {
    const panel = renderHook(() => ({
      chat: useAssistant(local, true),
      receipts: useToolReceipts(),
    }))
    let finish: ((response: Response) => void) | undefined
    fetchMock.mockResolvedValueOnce(call('resume_driver', { name: 'motor' }))
    driverChecks('motor', true)
    driverChecks('motor', true).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    let pending: Promise<void> | undefined
    act(() => {
      pending = panel.result.current.chat.send('resume')
    })
    await approveLocal(panel)
    await waitFor(() => expect(panel.result.current.chat.pending).toBeTruthy())
    act(() => panel.result.current.chat.answerConfirm(true))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(6))
    act(() => panel.result.current.chat.stop())
    expect(panel.result.current.receipts[0]).toMatchObject({
      name: 'resume_driver',
      status: 'unknown',
    })
    panel.unmount()
    setActiveConnection({ ...live, instanceId: 'beta' })
    await act(async () => {
      finish?.(new Response(null, { status: 204 }))
      await pending
    })
    const again = renderHook(() => useToolReceipts())
    expect(again.result.current).toEqual([])
    setActiveConnection(live)
    again.rerender()
    expect(again.result.current[0]).toMatchObject({ status: 'executed', name: 'resume_driver' })
    expect(fetchMock).toHaveBeenCalledTimes(6)
  })

  it('confirms a normalized tag write, preserves the same command and exposes the real request ID on refusal', async () => {
    const panel = renderHook(() => ({
      chat: useAssistant(local, true),
      receipts: useToolReceipts(),
    }))
    const command = {
      driver: 'plc',
      tag: 'switch',
      value: true,
      type: 'bool',
      raw: false,
      write_revision: 'plcA',
    }
    const point = { ...command, value: false, timestamp: '2026-11-27T10:30:00Z', quality: 0 }
    let postBody: Record<string, unknown> | undefined
    let calls = 0
    fetchMock.mockImplementation(async (url, init) => {
      const path = new URL(String(url)).pathname
      if (path === '/v1/chat/completions')
        return calls++ === 0 ? call('write_tag', command) : completion({ content: 'done' })
      if (path === '/drivers')
        return Response.json({
          drivers: [
            {
              name: 'plc',
              state: 2,
              can_write: true,
              write_route: 'driver-tag',
              write_revision: 'plcA',
            },
          ],
        })
      if (path === '/tags/snapshot')
        return Response.json({ scope: { driver: 'plc' }, complete: true, points: [point] })
      if (path === '/tags/catalog')
        return Response.json({
          tags: [{ driver: 'plc', name: 'switch', type: 'bool', address: '0' }],
          total: 1,
        })
      if (path !== '/write') throw new Error('unexpected URL')
      postBody = JSON.parse(String(init?.body))
      return Response.json({ success: false, error: 'refused', request_id: postBody?.request_id })
    })
    let pending: Promise<void> | undefined
    act(() => {
      pending = panel.result.current.chat.send('write')
    })
    await approveLocal(panel)
    await waitFor(() => expect(panel.result.current.chat.pending?.command?.value).toBe(true))
    const preview = panel.result.current.chat.pending?.command
    expect(Object.isFrozen(preview)).toBe(true)
    expect(postBody).toBeUndefined()
    await act(async () => {
      panel.result.current.chat.answerConfirm(true)
      await pending
    })
    const receipt = panel.result.current.receipts[0]
    expect(receipt.command).toBe(preview)
    expect(receipt.status).toBe('rejected')
    expect(receipt.requestId).toBeTruthy()
    expect(postBody).toEqual({
      ...command,
      value: true,
      request_id: receipt.requestId,
      write_revision: 'plcA',
    })
    expect(panel.result.current.chat.entries.at(-1)?.unverified).toBe(true)
  })

  it('stops before dispatch on an identical reconnect during confirmation', async () => {
    const panel = renderHook(() => ({
      chat: useAssistant(local, true),
      receipts: useToolReceipts(),
    }))
    fetchMock.mockResolvedValueOnce(call('ack_alert', { key: 'r|d|t' })).mockResolvedValueOnce(
      Response.json({
        alerts: [
          {
            key: 'r|d|t',
            rule: 'r',
            driver: 'd',
            tag: 't',
            first_fired: '2026-11-27T10:30:00Z',
            last_fired: '2026-11-27T10:30:00Z',
            quality: 0,
            count: 1,
            acked: false,
          },
        ],
        history: [],
        active_count: 1,
        acked_count: 0,
      }),
    )
    let pending: Promise<void> | undefined
    act(() => {
      pending = panel.result.current.chat.send('ack')
    })
    await approveLocal(panel)
    await waitFor(() => expect(panel.result.current.chat.pending).toBeTruthy())
    setActiveConnection(live)
    await act(async () => {
      panel.result.current.chat.answerConfirm(true)
      await pending
    })
    expect(panel.result.current.receipts[0]).toMatchObject({ status: 'unsent', name: 'ack_alert' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it.each(['refusal', 'unknown', 'changed', 'revoked'] as const)(
    'does not repeat a proposal after %s',
    async (mode) => {
      const panel = renderHook(() => ({
        chat: useAssistant(local, true),
        receipts: useToolReceipts(),
      }))
      fetchMock.mockResolvedValueOnce(call('pause_driver', { name: 'plc' }))
      driverChecks('plc', false)
      if (mode === 'changed' || mode === 'unknown')
        driverChecks('plc', false, mode === 'changed' ? 'rev2' : 'rev1')
      if (mode === 'unknown') fetchMock.mockResolvedValueOnce(new Response('lost', { status: 503 }))
      let pending: Promise<void> | undefined
      act(() => {
        pending = panel.result.current.chat.send('pause')
      })
      await approveLocal(panel)
      await waitFor(() => expect(panel.result.current.chat.pending).toBeTruthy())
      if (mode === 'revoked') useAssistantStore.getState().setSiteAllowWrite(false)
      await act(async () => {
        panel.result.current.chat.answerConfirm(mode !== 'refusal')
        await pending
      })
      const paths = fetchMock.mock.calls.map(([url]) => new URL(String(url)).pathname)
      expect(paths.filter((p) => p.endsWith('/pause'))).toHaveLength(mode === 'unknown' ? 1 : 0)
      expect(paths.filter((p) => p.endsWith('/completions'))).toHaveLength(1)
      expect(panel.result.current.chat.pending).toBeNull()
      expect(panel.result.current.receipts[0].status).toBe(
        mode === 'unknown' ? 'unknown' : 'unsent',
      )
    },
  )
})
