// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useConfigHistory } from '@/hooks/useConfigHistory'
import { activateConfigDrafts } from '@/stores/configDraftStore'
import { useConfigHistoryStore } from '@/stores/configHistoryStore'

const owner = { id: 'one', baseUrl: 'http://test', secret: 'connection-secret' }

describe('useConfigHistory', () => {
  beforeEach(() => {
    activateConfigDrafts(owner)
    useConfigHistoryStore.getState().reset()
    localStorage.clear()
    sessionStorage.clear()
  })

  afterEach(cleanup)

  it('records the exact applied source and version without writing secrets into browser storage', () => {
    const { result } = renderHook(() => useConfigHistory())
    const yaml = `secret: secret-value\nname: \${NAME}\n`
    act(() => result.current.addSnapshot(yaml, 'PUT /configs', '"one"'))
    expect(result.current.history).toEqual([
      { timestamp: expect.any(Number), action: 'PUT /configs', yaml, etag: '"one"' },
    ])
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
    act(() => result.current.clearHistory())
    expect(result.current.history).toEqual([])
  })

  it('keeps at most ten snapshots per connection, including changed credentials at the same address', () => {
    const { result } = renderHook(() => useConfigHistory())
    for (let i = 0; i < 15; i++) act(() => result.current.addSnapshot(`yaml-${i}`))
    expect(result.current.history).toHaveLength(10)
    expect(result.current.history[0].yaml).toBe('yaml-14')
    act(() => activateConfigDrafts({ ...owner, secret: 'other' }))
    expect(result.current.history).toEqual([])
    act(() => result.current.addSnapshot('new account'))
    act(() => activateConfigDrafts({ ...owner, id: 'two' }))
    expect(result.current.history).toEqual([])
    act(() => activateConfigDrafts(owner))
    expect(result.current.history).toHaveLength(10)
    expect(result.current.history[0].yaml).toBe('yaml-14')
  })

  it.each([
    'not-json',
    JSON.stringify([{ timestamp: 1000, yaml: 'unattributed', action: 'PUT /configs' }]),
  ])('never loads or migrates unowned local storage entries', (raw) => {
    localStorage.setItem('corec_config_history', raw)
    useConfigHistoryStore.getState().reset()
    const { result } = renderHook(() => useConfigHistory())
    expect(result.current.history).toEqual([])
    act(() => result.current.addSnapshot('new'))
    expect(localStorage.getItem('corec_config_history')).toBe(raw)
  })
})
