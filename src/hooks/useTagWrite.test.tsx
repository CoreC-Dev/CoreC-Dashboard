// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook } from '@testing-library/react'
import type React from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { setActiveConnection } from '@/api/activeConnection'
import { useTagWrite } from '@/hooks/useTagWrite'
import i18n from '@/i18n'
import { connectWrites, mockWriteServer } from '@/test/writeServer'
import type { DataPoint } from '@/types/models'

let server: ReturnType<typeof mockWriteServer>
let conn: ReturnType<typeof connectWrites>
beforeAll(async () => {
  await i18n.changeLanguage('en')
})
beforeEach(() => {
  conn = connectWrites()
  server = mockWriteServer()
})
afterEach(() => {
  cleanup()
  setActiveConnection(null)
  vi.unstubAllGlobals()
})

function start(point: DataPoint = server.points[2]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
  const view = renderHook(() => useTagWrite('inst-1'), { wrapper })
  act(() => view.result.current.openWrite(point))
  return view
}

describe('tag write session', () => {
  it('does not prefill a null reading or silently select a boolean', () => {
    const { result } = start({ ...server.points[2], type: 'string', value: null })
    expect(result.current.writeValue).toBe('')
    act(() => result.current.closeWrite())
    act(() => result.current.openWrite(server.points[0]))
    expect(result.current.writeValue).toBe('')
  })

  it.each([
    ['uint64', '9007199254740992'],
    ['int8', '128'],
    ['float32', '   '],
    ['int16', '2.3'],
  ] as const)('blocks invalid %s input before any HTTP request', async (type, value) => {
    const { result } = start({ ...server.points[2], type })
    act(() => result.current.setWriteValue(value))
    await act(() => result.current.previewWrite())
    expect(result.current.inputError).toBeTruthy()
    expect(result.current.prepared).toBeNull()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('binds a frozen typed boolean and consumes a preview once even for duplicate confirm events', async () => {
    const { result } = start(server.points[1])
    act(() => result.current.setWriteValue(' TRUE '))
    await act(() => result.current.previewWrite())
    expect(server.requests).toHaveLength(0)
    expect(Object.isFrozen(result.current.prepared)).toBe(true)
    expect(result.current.prepared).toEqual({
      driver: 'plc1',
      device: 'meter-02',
      tag: 'pump',
      type: 'bool',
      value: true,
      raw: false,
    })
    const approve = result.current.confirmWrite
    await act(async () => {
      await Promise.all([approve(), approve()])
    })
    expect(server.requests).toHaveLength(1)
    expect(server.requests[0].body).toMatchObject({ device: 'meter-02', value: true })
    expect(result.current.result?.kind).toBe('confirmed')
  })

  it('aborts a late preview on dismissal and ignores it after another tag opens', async () => {
    const { result } = start()
    expect(result.current.writeValue).toBe('10')
    await act(async () => {
      const preview = result.current.previewWrite()
      result.current.closeWrite()
      result.current.openWrite(server.points[0])
      await preview
    })
    expect(result.current.prepared).toBeNull()
    expect(result.current.selectedTagForWrite?.device).toBe('meter-01')
    expect(result.current.writeError).toBeNull()
    expect(server.requests).toHaveLength(0)
  })

  it('will not retarget after an address change even if the instance ID is the same', async () => {
    const { result } = start()
    await act(() => result.current.previewWrite())
    expect(result.current.prepared).toBeTruthy()
    setActiveConnection({ ...conn, baseUrl: 'http://other.test' })
    await act(() => result.current.confirmWrite())
    expect(result.current.writeError).toMatch(/Not sent/)
    expect(server.requests).toHaveLength(0)
  })

  it('invalidates an already displayed approval on unmount', async () => {
    const { result, unmount } = start()
    await act(() => result.current.previewWrite())
    const approve = result.current.confirmWrite
    unmount()
    await approve()
    expect(server.requests).toHaveLength(0)
  })
})
