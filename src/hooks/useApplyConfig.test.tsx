// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { setActiveConnection } from '@/api/activeConnection'
import { useApplyConfig } from '@/hooks/useApplyConfig'
import i18n from '@/i18n'
import { useConfigDraftStore } from '@/stores/configDraftStore'
import { useConfigStore } from '@/stores/configStore'

const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>()
const target = {
  instanceId: 'test-instance',
  baseUrl: 'http://test',
  secret: '',
  useProxy: 'direct',
} as const
const initial = 'global: { log-level: info }'
const store = useConfigStore.getState()

beforeAll(async () => {
  await i18n.changeLanguage('en')
})

beforeEach(() => {
  setActiveConnection(target)
  vi.stubGlobal('fetch', fetchMock)
  store.reset()
  store.replaceFromServer(initial, '"base"')
  store.updateGlobalField('log-level', 'debug')
})

afterEach(() => {
  cleanup()
  fetchMock.mockReset()
  vi.unstubAllGlobals()
  setActiveConnection(null)
})

function mountApplyConfig() {
  const client = new QueryClient()
  const { result } = renderHook(
    () =>
      useApplyConfig({
        getWorkingYaml: store.getWorkingYaml,
        getSavedYaml: store.getSavedYaml,
        markSaved: store.markSaved,
        validationErrors: undefined,
      }),
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  )
  act(() => result.current.openDialog())
  return result
}

function putCalls() {
  return fetchMock.mock.calls.filter(([, init]) => init.method === 'PUT')
}
const success = () => new Response(null, { status: 204, headers: { ETag: '"after"' } })

describe('form preview and authorization', () => {
  it('blocks a draft without a server baseline, even if confirmation is invoked directly', async () => {
    store.reset()
    store.markSeedFailed('backend restarting')
    expect(store.loadFromYaml(initial)).toBeNull()
    const draft = useConfigStore.getState()
    const result = mountApplyConfig()
    await act(() => result.current.dialogProps.onConfirm())
    expect(result.current.applyError).toBe(i18n.t('configCenter.applyBlockedSeed'))
    expect(fetchMock).not.toHaveBeenCalled()
    expect(useConfigStore.getState()).toBe(draft)
    expect(draft.savedConfig).toBeNull()
    expect(draft.dirty).toBe(true)
  })

  it('reviews the exact version and payload including warnings before one explicit PUT', async () => {
    fetchMock
      .mockResolvedValueOnce(
        Response.json({
          valid: true,
          warnings: ['no management API'],
          env_materialization: true,
          restart_required: ['global.api'],
        }),
      )
      .mockResolvedValueOnce(success())
    const result = mountApplyConfig()
    await waitFor(() => expect(result.current.dialogProps.preflight.state).toBe('ready'))
    const { preflight, validationWarnings, onConfirm, afterYaml } = result.current.dialogProps
    expect(validationWarnings).toEqual(['no management API'])
    expect(preflight).toMatchObject({
      etag: '"base"',
      restart: ['global.api'],
      envMaterialization: true,
    })
    expect(putCalls()).toHaveLength(0)
    await act(async () => {
      await Promise.all([onConfirm(), onConfirm()])
    })
    expect(putCalls()).toHaveLength(1)
    const [check, put] = fetchMock.mock.calls
    expect(check[0]).toContain('/configs/validate')
    for (const [, init] of [check, put])
      expect(new Headers(init.headers).get('If-Match')).toBe('"base"')
    expect(JSON.parse(String(check[1].body))).toEqual({ payload: afterYaml })
    expect(JSON.parse(String(put[1].body))).toEqual({
      payload: afterYaml,
      allow_env_materialization: true,
    })
    expect(result.current.open).toBe(false)
    expect(useConfigStore.getState()).toMatchObject({ dirty: false, savedETag: '"after"' })
  })

  it('revokes stale confirmations on edits, ignores late checks and blocks reconnects', async () => {
    let resolve!: (response: Response) => void
    fetchMock
      .mockResolvedValueOnce(Response.json({ valid: true }))
      .mockImplementationOnce(
        () =>
          new Promise((done) => {
            resolve = done
          }),
      )
      .mockResolvedValueOnce(Response.json({ valid: true, warnings: ['newest'] }))
    const result = mountApplyConfig()
    await waitFor(() => expect(result.current.dialogProps.preflight.state).toBe('ready'))
    const oldConfirm = result.current.dialogProps.onConfirm
    act(() => store.updateGlobalField('log-level', 'warn'))
    expect(result.current.dialogProps.preflight.state).toBe('checking')
    await act(() => result.current.dialogProps.onConfirm())
    act(() => store.updateGlobalField('log-level', 'error'))
    await waitFor(() => expect(result.current.dialogProps.validationWarnings).toEqual(['newest']))
    await act(async () => resolve(Response.json({ valid: true, warnings: ['stale'] })))
    await act(() => oldConfirm())
    expect(result.current.dialogProps.validationWarnings).toEqual(['newest'])
    setActiveConnection(target)
    await act(() => result.current.dialogProps.onConfirm())
    expect(putCalls()).toHaveLength(0)
    expect(useConfigStore.getState().dirty).toBe(true)
  })

  it('uses the shared form source on list pages and never replaces YAML edited in flight', async () => {
    const source = `# draft\n${initial}`
    useConfigDraftStore.setState({ yaml: source, syncedYaml: source })
    let finish!: (response: Response) => void
    fetchMock.mockResolvedValueOnce(Response.json({ valid: true })).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    const result = mountApplyConfig()
    await waitFor(() => expect(result.current.dialogProps.preflight.state).toBe('ready'))
    const expected = source.replace('info', 'debug')
    expect(result.current.dialogProps.afterYaml).toBe(expected)
    act(() => {
      void result.current.dialogProps.onConfirm()
    })
    await waitFor(() => expect(putCalls()).toHaveLength(1))
    const latest = `${source}\n# still typing`
    act(() => {
      useConfigDraftStore.setState({ yaml: latest })
    })
    await act(async () => finish(success()))
    await waitFor(() => expect(result.current.open).toBe(false))
    expect(store.getSavedYaml()).toBe(expected)
    expect(useConfigDraftStore.getState()).toMatchObject({
      yaml: latest,
      baseline: { yaml: initial, etag: '"base"' },
    })
  })

  it('preserves newer edits made during a successful PUT', async () => {
    let resolve!: (response: Response) => void
    fetchMock
      .mockResolvedValueOnce(Response.json({ valid: true }))
      .mockImplementationOnce(
        () =>
          new Promise((done) => {
            resolve = done
          }),
      )
      .mockResolvedValueOnce(Response.json({ valid: true }))
    const result = mountApplyConfig()
    await waitFor(() => expect(result.current.dialogProps.preflight.state).toBe('ready'))
    act(() => {
      void result.current.dialogProps.onConfirm()
    })
    await waitFor(() => expect(putCalls()).toHaveLength(1))
    act(() => store.updateGlobalField('log-level', 'warn'))
    await act(async () => resolve(success()))
    await waitFor(() => expect(result.current.open).toBe(false))
    expect(useConfigStore.getState()).toMatchObject({
      savedConfig: { global: { 'log-level': 'debug' } },
      savedETag: '"after"',
      workingConfig: { global: { 'log-level': 'warn' } },
      workingETag: '"base"',
      dirty: true,
    })
  })

  it('keeps a stale PUT after legacy validation in comparison mode without retrying', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(null, { status: 412 }))
      .mockResolvedValueOnce(new Response('global: { log-level: warn }'))
    const result = mountApplyConfig()
    await waitFor(() => expect(result.current.dialogProps.preflight.state).toBe('unsupported'))
    await act(() => result.current.dialogProps.onConfirm())
    await waitFor(() => expect(result.current.dialogProps.beforeYaml).toContain('warn'))
    expect(result.current.dialogProps.conflict).toBe(true)
    await act(() => result.current.dialogProps.onConfirm())
    expect(putCalls()).toHaveLength(1)
    expect(useConfigStore.getState()).toMatchObject({ workingETag: '"base"', dirty: true })
  })

  it('blocks a stale preflight and reads the latest server version only for comparison', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 412 }))
      .mockResolvedValueOnce(new Response('global: { log-level: warn }'))
    const result = mountApplyConfig()
    await waitFor(() => expect(result.current.dialogProps.beforeYaml).toContain('warn'))
    expect(result.current.dialogProps.conflict).toBe(true)
    await act(() => result.current.dialogProps.onConfirm())
    expect(putCalls()).toHaveLength(0)
    expect(useConfigStore.getState()).toMatchObject({ workingETag: '"base"', dirty: true })
  })

  it('keeps the draft and blocks repeated requests when the response is lost', async () => {
    fetchMock
      .mockResolvedValueOnce(Response.json({ valid: true }))
      .mockRejectedValueOnce(new TypeError('Network error'))
    const result = mountApplyConfig()
    await waitFor(() => expect(result.current.dialogProps.preflight.state).toBe('ready'))
    await act(() => result.current.dialogProps.onConfirm())
    await waitFor(() => expect(result.current.dialogProps.applyError).toContain('Network error'))
    await act(() => result.current.dialogProps.onConfirm())
    expect(putCalls()).toHaveLength(1)
    expect(useConfigStore.getState()).toMatchObject({ workingETag: '"base"', dirty: true })
  })

  it.each([400, 500])('blocks invalid or failed validation (%s)', async (status) => {
    fetchMock.mockResolvedValueOnce(
      Response.json({ valid: false, error: 'no transports' }, { status }),
    )
    const result = mountApplyConfig()
    await waitFor(() => expect(result.current.dialogProps.preflight.state).toBe('error'))
    if (status === 400) expect(result.current.applyError).toContain('no transports')
    await act(() => result.current.dialogProps.onConfirm())
    expect(putCalls()).toHaveLength(0)
    expect(useConfigStore.getState().dirty).toBe(true)
  })

  it('labels an unavailable endpoint before allowing an informed PUT without an env override', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response('not found', { status: 404 }))
      .mockResolvedValueOnce(success())
    const result = mountApplyConfig()
    await waitFor(() => expect(result.current.dialogProps.preflight.state).toBe('unsupported'))
    expect(putCalls()).toHaveLength(0)
    await act(() => result.current.dialogProps.onConfirm())
    expect(putCalls()).toHaveLength(1)
    expect(JSON.parse(String(putCalls()[0][1].body))).not.toHaveProperty(
      'allow_env_materialization',
    )
  })
})
