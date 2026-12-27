// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { setActiveConnection } from '@/api/activeConnection'
import { loadSelectedProvider } from '@/lib/assistantStorage'
import {
  isSiteWriteAllowed,
  useAssistantSettings,
  useAssistantStore,
} from '@/stores/assistantStore'
import { useConnectionStore } from '@/stores/connectionStore'

const site = { instanceId: 'site-a', baseUrl: 'https://site.test', secret: '' }
const model = { name: 'same', model: 'model', baseUrl: 'https://model.test/v1' }

function connect(instanceId = site.instanceId) {
  setActiveConnection({ ...site, instanceId })
  useConnectionStore.getState().setConnected(true)
}

afterEach(() => {
  cleanup()
  setActiveConnection(null)
  useConnectionStore.getState().setConnected(false)
  useAssistantStore.setState(useAssistantStore.getInitialState())
  localStorage.clear()
  sessionStorage.clear()
})

describe('assistant settings', () => {
  it('stores the assigned IDs and resolves only an explicit selection, not a first or namesake', () => {
    const { result } = renderHook(useAssistantSettings)
    act(() => result.current.setProviders([model, { ...model, model: 'second' }], null))
    const [a, b] = result.current.providers
    expect(a.id).toBeTruthy()
    expect(b.id).not.toBe(a.id)
    expect(result.current.provider).toBeNull()
    act(() => result.current.setProviders([a, b], b.id!))
    expect(result.current.selected).toBe(b.id)
    expect(result.current.provider).toEqual(b)
    expect(loadSelectedProvider()).toEqual(b)
    act(() => result.current.setProviders([a], b.id!))
    expect(result.current.selected).toBeNull()
    expect(result.current.provider).toBeNull()
    expect(loadSelectedProvider()).toBeNull()
  })

  it('requires an active site and both switches, and never revives a revoked site permission', () => {
    const { result } = renderHook(useAssistantSettings)
    expect(result.current.allowWrite).toBe(false)
    expect(result.current.siteAllowWrite).toBe(false)
    expect(isSiteWriteAllowed()).toBe(false)
    act(() => {
      result.current.setAllowWrite(true)
      result.current.setSiteAllowWrite(true)
      connect()
    })
    expect(isSiteWriteAllowed()).toBe(false)
    act(() => result.current.setAllowWrite(false))
    act(() => result.current.setSiteAllowWrite(true))
    act(() => result.current.setAllowWrite(true))
    expect(result.current.siteAllowWrite).toBe(false)
    act(() => result.current.setSiteAllowWrite(true))
    expect(result.current.siteAllowWrite).toBe(true)
    expect(isSiteWriteAllowed()).toBe(true)
    act(() => result.current.setAllowWrite(false))
    expect(isSiteWriteAllowed()).toBe(false)
    act(() => result.current.setAllowWrite(true))
    expect(result.current.siteAllowWrite).toBe(false)
    act(() => result.current.setSiteAllowWrite(true))
    act(() => result.current.setSiteAllowWrite(false))
    expect(isSiteWriteAllowed()).toBe(false)
    expect(result.current.allowWrite).toBe(true)
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
  })

  it.each(['site-a', 'site-b'])(
    'rechecks dispatch before render on reconnect to %s',
    (instanceId) => {
      connect()
      const { result } = renderHook(useAssistantSettings)
      const previousSwitch = result.current.setSiteAllowWrite
      act(() => result.current.setAllowWrite(true))
      act(() => previousSwitch(true))
      expect(isSiteWriteAllowed()).toBe(true)
      setActiveConnection({ ...site, instanceId })
      expect(isSiteWriteAllowed()).toBe(false)
      act(() => useConnectionStore.getState().setConnected(true))
      expect(result.current.siteAllowWrite).toBe(false)
      act(() => previousSwitch(true))
      expect(isSiteWriteAllowed()).toBe(false)
      act(() => result.current.setSiteAllowWrite(true))
      expect(isSiteWriteAllowed()).toBe(true)
      act(() => {
        setActiveConnection(null)
        useConnectionStore.getState().setConnected(false)
      })
      expect(result.current.siteAllowWrite).toBe(false)
      act(() => connect())
      expect(isSiteWriteAllowed()).toBe(false)
    },
  )
})
