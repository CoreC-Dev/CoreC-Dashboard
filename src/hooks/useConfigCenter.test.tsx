// @vitest-environment jsdom
/**
 * useConfigCenter — coverage: applied YAML becomes the saved baseline
 * while divergent form edits stay pending; mode-switch bridge;
 * hot-reload acknowledgement guard.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import type React from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { useConfigCenter } from '@/hooks/useConfigCenter'
import i18n from '@/i18n'
import { CONFIG_TEMPLATES } from '@/lib/configTemplates'
import { parseConfigYaml } from '@/lib/configYaml'
import { activateConfigDrafts, useConfigDraftStore } from '@/stores/configDraftStore'
import { useConfigHistoryStore } from '@/stores/configHistoryStore'
import { useConfigStore } from '@/stores/configStore'
import { useConnectionStore } from '@/stores/connectionStore'

// apiRequest reads the active connection singleton for baseUrl/secret.
vi.mock('@/api/activeConnection', () => ({
  getActiveConnection: () => ({
    instanceId: 'test-instance',
    baseUrl: 'http://test',
    secret: 'test-secret',
  }),
  getConnectionGeneration: () => 1,
  setActiveConnection: vi.fn(),
}))

const SERVER_YAML = `global:
  log-level: info
  api:
    listen: 0.0.0.0:9090
    secret: test-secret
drivers:
  - name: d1
    type: modbus-tcp
    settings:
      host: 10.0.0.1
    tags:
      - name: t1
        address: "40001"
        type: float32
`
// YAML-mode edit: log level only — does NOT contain the form-side edit.
const YAML_WITH_OTHER_EDIT = `global:
  log-level: debug
  api:
    listen: 0.0.0.0:9090
    secret: test-secret
drivers:
  - name: d1
    type: modbus-tcp
    settings:
      host: 10.0.0.1
    tags:
      - name: t1
        address: "40001"
        type: float32
`

const fetchMock = vi.fn()

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function route(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.toString()
  return input.url
}

beforeAll(() => {
  vi.stubGlobal('fetch', fetchMock)
  // Pin English so status/banner strings are deterministic.
  void i18n.changeLanguage('en')
})

beforeEach(() => {
  localStorage.clear()
  useConfigStore.getState().reset()
  useConnectionStore.getState().setConnected(true)

  const putCalls: string[] = []
  fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = route(input)
    const method = init?.method ?? 'GET'
    if (url.includes('/configs/raw')) {
      return Promise.resolve(
        new Response(SERVER_YAML, { status: 200, headers: { 'content-type': 'application/yaml' } }),
      )
    }
    if (url.includes('/configs/validate')) {
      return Promise.resolve(jsonResponse({ valid: true, warnings: [] }))
    }
    if (url.includes('/configs') && method === 'PUT') {
      putCalls.push(String(init?.body ?? ''))
      return Promise.resolve(new Response('', { status: 200 }))
    }
    if (url.includes('/configs')) {
      // GET /configs — overview summary.
      return Promise.resolve(jsonResponse({ global: { 'log-level': 'info' } }))
    }
    return Promise.resolve(jsonResponse({}))
  })
  fetchMock.mock.calls.length = 0
  // Expose the captured PUT payloads to assertions via the mock itself.
  ;(fetchMock as unknown as { putCalls: string[] }).putCalls = putCalls
})

// vitest.config.ts has no `globals: true`, so @testing-library/react's
// auto-cleanup never registers — clean up explicitly between tests.
afterEach(() => {
  cleanup()
  fetchMock.mockClear()
  vi.clearAllMocks()
})

function putPayloads(): string[] {
  const calls = (fetchMock as unknown as { putCalls?: string[] }).putCalls ?? []
  const all = fetchMock.mock.calls.filter(
    (c) => (c[1] as RequestInit | undefined)?.method === 'PUT',
  )
  // The routed implementation recorded payloads; fall back to raw calls.
  return calls.length > 0 ? calls : all.map((c) => String((c[1] as RequestInit)?.body ?? ''))
}

// Module-level test provider.
function TestProviders({ client, children }: { client: QueryClient; children: React.ReactNode }) {
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>
  )
}

function createWrapper() {
  const qc = new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchInterval: false, staleTime: Infinity },
      mutations: { retry: false },
    },
  })
  // Anonymous bound arrow; the named component lives at module level.
  return ({ children }: { children: React.ReactNode }) => (
    <TestProviders client={qc}>{children}</TestProviders>
  )
}

/** Mount the hook and wait for the auto-load of the server YAML. */
async function mountSeeded() {
  const wrapper = createWrapper()
  const rendered = renderHook(() => useConfigCenter(), { wrapper })
  await waitFor(() => expect(rendered.result.current.yamlContent).toBe(SERVER_YAML))
  await waitFor(() => expect(useConfigStore.getState().savedConfig).not.toBeNull())
  return rendered
}

type Center = { current: ReturnType<typeof useConfigCenter> }

async function previewYaml(result: Center, state: 'ready' | 'error' = 'ready') {
  act(() => result.current.handleHotReload())
  if (result.current.applyGuardOpen) act(() => result.current.applyGuardProceed())
  await waitFor(() => expect(result.current.yamlDialogProps.preflight.state).toBe(state))
}

async function applyYaml(result: Center) {
  await previewYaml(result)
  await act(async () => {
    await result.current.handleYamlApplyConfirm()
  })
}

async function applyForm(result: Center) {
  act(() => result.current.openApplyDialog())
  await waitFor(() => expect(result.current.applyDialogProps.preflight.state).toBe('ready'))
  await act(async () => {
    await result.current.applyDialogProps.onConfirm()
  })
}

describe('config snapshot concurrency', () => {
  function versionedServer() {
    const server = { yaml: SERVER_YAML, etag: '"base"', accept: false }
    const puts: { ifMatch: string | null; payload: string }[] = []
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = route(input)
      if (url.includes('/configs/raw')) {
        return new Response(server.yaml, {
          headers: { 'content-type': 'application/yaml', ETag: server.etag },
        })
      }
      if (url.includes('/configs/validate')) return jsonResponse({ valid: true })
      if (init?.method === 'PUT') {
        const data = JSON.parse(String(init.body))
        expect(Object.keys(data)).toEqual(['payload'])
        puts.push({ ifMatch: new Headers(init.headers).get('If-Match'), payload: data.payload })
        return server.accept
          ? new Response(null, { status: 204, headers: { ETag: '"applied"' } })
          : jsonResponse({ error: 'stale' }, 412)
      }
      return jsonResponse({})
    })
    return { server, puts }
  }

  it('keeps the staged proposal version across refetch and shows the server diff without retrying a 412', async () => {
    const { server, puts } = versionedServer()
    const { result } = await mountSeeded()
    const target = { kind: 'driver', name: 'd1' } as const
    const source = {
      schema_version: '1',
      scope: 'drivers',
      captured_at: 't',
      config_digest: 'sha256:x',
      redacted: [],
      drivers: [{ name: 'd1', type: 'modbus-tcp', settings: { host: '10.0.0.1' } }],
    }
    act(() => {
      const staged = useConfigStore.getState().stageProposal(
        {
          config_digest: 'sha256:x',
          target,
          changes: [
            {
              path: 'drivers.0.settings.host',
              before: '10.0.0.1',
              after: '10.0.0.2',
              reason: 'move',
              confidence: 'high',
            },
          ],
          unknowns: [],
          risks: [],
        },
        target,
        { source, current: source },
      )
      expect(staged?.applied).toBe(1)
    })
    server.yaml = SERVER_YAML.replace('10.0.0.1', '10.0.0.3')
    server.etag = '"remote"'
    await act(async () => {
      await result.current.rawConfigQuery.refetch()
    })
    await applyForm(result)
    await waitFor(() => expect(result.current.applyDialogProps.beforeYaml).toBe(server.yaml))
    expect(result.current.applyDialogProps.applyError).toMatch(/reload/i)
    expect(result.current.applyDialogProps.conflict).toBe(true)
    expect(result.current.applyDialogProps.afterYaml).toContain('10.0.0.2')
    expect(useConfigStore.getState()).toMatchObject({
      dirty: true,
      workingETag: '"base"',
      savedETag: '"base"',
    })
    await act(async () => {
      await result.current.applyDialogProps.onConfirm()
    })
    expect(puts).toEqual([{ ifMatch: '"base"', payload: expect.stringContaining('10.0.0.2') }])
  })

  it('retains YAML on conflict and adopts the new version only after confirmed reload', async () => {
    const { server, puts } = versionedServer()
    const { result } = await mountSeeded()
    act(() => result.current.setYamlContent(YAML_WITH_OTHER_EDIT))
    server.yaml = SERVER_YAML.replace('info', 'warn')
    server.etag = '"remote"'
    await act(async () => {
      await result.current.rawConfigQuery.refetch()
    })
    await applyYaml(result)
    await waitFor(() => expect(result.current.yamlConflict.yaml).toBe(server.yaml))
    expect(result.current.yamlApplyError).toMatch(/reload/i)
    expect(result.current.yamlContent).toBe(YAML_WITH_OTHER_EDIT)
    expect(puts).toEqual([{ ifMatch: '"base"', payload: YAML_WITH_OTHER_EDIT }])
    act(() => result.current.handleLoadFromServer())
    expect(result.current.loadConfirmOpen).toBe(true)
    expect(result.current.yamlContent).toBe(YAML_WITH_OTHER_EDIT)
    act(() => result.current.confirmPendingLoad())
    await waitFor(() => expect(result.current.yamlContent).toBe(server.yaml))
    expect(useConfigStore.getState().workingETag).toBe('"remote"')
    server.accept = true
    act(() => result.current.setYamlContent(YAML_WITH_OTHER_EDIT))
    await applyYaml(result)
    expect(puts[1]).toEqual({ ifMatch: '"remote"', payload: YAML_WITH_OTHER_EDIT })
    expect(useConfigStore.getState().workingETag).toBe('"applied"')
  })

  it('uses the 204 version for subsequent YAML edits but not for pending form edits', async () => {
    const { server, puts } = versionedServer()
    const { result } = await mountSeeded()
    server.accept = true
    server.etag = '"newer-read"'
    act(() => {
      useConfigStore.getState().updateGlobalField('engine.workers', 8)
      result.current.setYamlContent(YAML_WITH_OTHER_EDIT)
    })
    await applyYaml(result)
    expect(useConfigStore.getState()).toMatchObject({
      dirty: true,
      workingETag: '"base"',
      savedETag: '"applied"',
    })
    const next = YAML_WITH_OTHER_EDIT.replace('debug', 'warn')
    act(() => result.current.setYamlContent(next))
    await applyYaml(result)
    expect(puts[1].payload).toBe(next)
    server.accept = false
    await applyForm(result)
    await waitFor(() =>
      expect(puts.map((p) => p.ifMatch)).toEqual(['"base"', '"applied"', '"base"']),
    )
    expect(puts[2].payload).toContain('workers: 8')
  })

  it('advances the form on success without silently retagging a separate YAML draft', async () => {
    const { server, puts } = versionedServer()
    const { result } = await mountSeeded()
    server.accept = true
    act(() => {
      useConfigStore.getState().updateGlobalField('engine.workers', 8)
      result.current.setYamlContent(YAML_WITH_OTHER_EDIT)
    })
    await applyForm(result)
    await waitFor(() => expect(useConfigStore.getState().workingETag).toBe('"applied"'))
    server.accept = false
    await applyYaml(result)
    expect(puts.map((p) => p.ifMatch)).toEqual(['"base"', '"base"'])
    expect(result.current.yamlContent).toBe(YAML_WITH_OTHER_EDIT)
  })

  it('submits the commented editor source with an appended derived tag and advances both views to the accepted bytes', async () => {
    const { server, puts } = versionedServer()
    server.accept = true
    const source = `${SERVER_YAML}derived-tags:\n  - name: first # sensor\n    expr: 't1 + 1'\n    type: float64\n    interval: 5s\n`
    server.yaml = source
    const { result } = renderHook(() => useConfigCenter(), { wrapper: createWrapper() })
    await waitFor(() => expect(result.current.yamlContent).toBe(source))
    const draft = `# my unsaved note\n${source}`
    act(() => result.current.requestModeSwitch('yaml'))
    act(() => result.current.setYamlContent(draft))
    act(() => result.current.requestModeSwitch('form'))
    act(() => {
      useConfigStore
        .getState()
        .upsertDerivedTag({ name: 'second', expr: 't1 + 2', type: 'float64', interval: '5s' })
    })
    const expected = `${draft}  - name: second\n    expr: t1 + 2\n    type: float64\n    interval: 5s\n`
    expect(result.current.applyDialogProps.afterYaml).toBe(expected)
    expect(result.current.applyDialogProps.regeneratedFrom).toBeUndefined()
    expect(result.current.applyDialogProps.beforeYaml).toBe(source)
    await applyForm(result)
    expect(puts).toEqual([{ payload: expected, ifMatch: '"base"' }])
    expect(useConfigDraftStore.getState()).toMatchObject({
      yaml: expected,
      baseline: { yaml: expected, etag: '"applied"' },
    })
    expect(result.current.editorDirty).toBe(false)
    expect(useConfigStore.getState().getSavedYaml()).toBe(expected)
  })

  it('previews a lossy form edit, cancels without PUT and retains the original YAML and version even after applying the generated copy', async () => {
    const { server, puts } = versionedServer()
    server.accept = true
    const { result } = await mountSeeded()
    const draft = `# keep this\n${SERVER_YAML}`
    act(() => result.current.requestModeSwitch('yaml'))
    act(() => result.current.setYamlContent(draft))
    act(() => result.current.requestModeSwitch('form'))
    act(() => useConfigStore.getState().removeDriver('d1'))
    act(() => result.current.openApplyDialog())
    expect(result.current.applyDialogProps.regeneratedFrom).toBe(draft)
    expect(result.current.applyDialogProps.afterYaml).not.toContain('d1')
    act(() => result.current.applyDialogProps.onOpenChange(false))
    expect(puts).toHaveLength(0)
    expect(result.current.configDirty).toBe(true)
    act(() => result.current.requestModeSwitch('yaml'))
    expect(result.current.bridgeTarget).toBe('yaml')
    act(() => result.current.bridgeCancel())
    await applyForm(result)
    expect(puts).toHaveLength(1)
    expect(puts[0].payload).not.toContain('d1')
    expect(useConfigStore.getState().savedETag).toBe('"applied"')
    act(() => result.current.requestModeSwitch('yaml'))
    expect(result.current.yamlContent).toBe(draft)
    expect(result.current.editorDirty).toBe(true)
    expect(result.current.yamlDialogProps.preflight.etag).toBe('"base"')
    expect(result.current.yamlDialogProps.beforeYaml).toBe(SERVER_YAML)
  })

  it('omits If-Match on unversioned servers', async () => {
    const { result } = await mountSeeded()
    act(() => result.current.setYamlContent(YAML_WITH_OTHER_EDIT))
    await applyYaml(result)
    const put = fetchMock.mock.calls.find(([, init]) => init?.method === 'PUT')
    expect(put).toBeDefined()
    expect(new Headers(put?.[1].headers).has('If-Match')).toBe(false)
  })
})

describe('Config Center draft retention', () => {
  const owner = { id: 'one', baseUrl: 'http://test', secret: 'test' }

  it('retains edits in both views, cursor, original ETag and the unload guard across navigation, disconnect and switching connections', async () => {
    activateConfigDrafts(owner)
    const { server } = versionedDraft()
    const first = await mountSeeded()
    const raw = `${SERVER_YAML}# unsaved\nunfinished: [`
    act(() => first.result.current.requestModeSwitch('yaml'))
    act(() => {
      first.result.current.setYamlContent(raw)
      useConfigDraftStore.setState({ cursor: { lineNumber: 3, column: 4 } })
      useConfigStore.getState().updateGlobalField('engine.workers', 8)
    })
    first.unmount()
    useConnectionStore.getState().setConnected(false)
    const unloading = () => window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
    expect(unloading()).toBe(false)
    for (const other of [
      { ...owner, id: 'two' },
      { ...owner, secret: 'new' },
      { ...owner, baseUrl: 'http://other' },
      { ...owner, useProxy: 'proxy' as const },
    ]) {
      activateConfigDrafts(other)
      expect(useConfigStore.getState().workingConfig).toBeNull()
      expect(useConfigDraftStore.getState().yaml).not.toContain('unsaved')
      expect(unloading()).toBe(false)
    }
    activateConfigDrafts(owner)
    useConnectionStore.getState().setConnected(true)
    server.etag = '"remote"'
    const { result } = renderHook(() => useConfigCenter(), { wrapper: createWrapper() })
    await waitFor(() => expect(result.current.rawConfigQuery.data?.etag).toBe('"remote"'))
    expect(result.current.yamlContent).toBe(raw)
    expect(result.current.mode).toBe('yaml')
    expect(result.current.yamlDialogProps.preflight.etag).toBe('"original"')
    expect(result.current.staleDraft).toBe(true)
    expect(useConfigDraftStore.getState().cursor).toEqual({ lineNumber: 3, column: 4 })
    expect(useConfigStore.getState().workingConfig?.global?.engine?.workers).toBe(8)
    expect(useConfigStore.getState().workingETag).toBe('"original"')
    act(() => result.current.discardForm())
    expect(result.current.pendingKind).toBe('form')
    act(() => result.current.confirmPendingLoad())
    expect(result.current.yamlContent).toBe(raw)
    expect(result.current.configDirty).toBe(false)
    act(() => result.current.discardAll())
    act(() => result.current.confirmPendingLoad())
    expect(result.current.yamlContent).toBe(SERVER_YAML)
    expect(unloading()).toBe(true)
  })

  function versionedDraft() {
    const server = { etag: '"original"' }
    fetchMock.mockImplementation(async (input: RequestInfo | URL) =>
      route(input).includes('/configs/raw')
        ? new Response(SERVER_YAML, {
            headers: { ETag: server.etag, 'content-type': 'application/yaml' },
          })
        : jsonResponse({}),
    )
    return { server }
  }

  it('synchronizes single-sided edits without dumping comments, quoting, or environment references', async () => {
    const { result } = await mountSeeded()
    const yaml = `# local\n${SERVER_YAML.replace('test-secret', `"\${API_SECRET}"`)}`
    act(() => result.current.requestModeSwitch('yaml'))
    act(() => result.current.setYamlContent(yaml))
    act(() => result.current.handleImportYamlToForm())
    expect(result.current.mode).toBe('form')
    expect(result.current.applyDialogProps.afterYaml).toBe(yaml)
    act(() => useConfigStore.getState().updateGlobalField('log-level', 'debug'))
    act(() => result.current.handleSyncFormToYaml())
    expect(result.current.bridgeTarget).toBeNull()
    expect(result.current.yamlContent).toBe(yaml.replace('info', 'debug'))
    expect(result.current.mode).toBe('yaml')
    act(() => result.current.setYamlContent('broken: ['))
    act(() => result.current.requestModeSwitch('form'))
    expect(result.current.mode).toBe('yaml')
    expect(result.current.statusMsg?.type).toBe('error')
    expect(result.current.yamlContent).toBe('broken: [')
  })

  it('guards local snapshot loads and never uses a snapshot version as permission to write', async () => {
    versionedDraft()
    const { result } = await mountSeeded()
    act(() =>
      useConfigHistoryStore.getState().addSnapshot(YAML_WITH_OTHER_EDIT, 'PUT /configs', '"old"'),
    )
    const snapshot = result.current.history[0]
    act(() => result.current.setYamlContent(`${SERVER_YAML}# comment\n`))
    act(() => result.current.handleRestore(snapshot))
    expect(result.current.loadConfirmOpen).toBe(true)
    act(() => result.current.cancelPendingLoad())
    expect(result.current.yamlContent).toContain('# comment')
    act(() => result.current.handleRestore(snapshot))
    act(() => result.current.confirmPendingLoad())
    expect(result.current.yamlContent).toBe(YAML_WITH_OTHER_EDIT)
    expect(result.current.yamlDialogProps.preflight.etag).toBe('"original"')
    expect(result.current.configDirty).toBe(true)
    expect(putPayloads()).toHaveLength(0)
    act(() => result.current.clearHistory())
    act(() => result.current.handleRestore(snapshot))
    expect(result.current.loadConfirmOpen).toBe(false)
  })

  it('follows restores when clean but retains a dirty YAML draft on its original version', async () => {
    versionedDraft()
    const { result } = await mountSeeded()
    act(() => {
      useConfigStore.getState().markSavedFromYaml(YAML_WITH_OTHER_EDIT, '"restored"')
    })
    expect(result.current.yamlContent).toBe(YAML_WITH_OTHER_EDIT)
    expect(result.current.yamlDialogProps.preflight.etag).toBe('"restored"')
    act(() => result.current.setYamlContent(`${YAML_WITH_OTHER_EDIT}# local only`))
    act(() => {
      useConfigStore.getState().markSavedFromYaml(SERVER_YAML, '"next"')
    })
    expect(result.current.yamlContent).toContain('# local only')
    expect(result.current.staleDraft).toBe(true)
    expect(result.current.yamlDialogProps.preflight.etag).toBe('"restored"')
    expect(result.current.diffBaselineYaml).toBe(SERVER_YAML)
  })

  it('keeps structurally invalid YAML out of the form while preserving the raw draft', async () => {
    const { result } = await mountSeeded()
    act(() => result.current.requestModeSwitch('yaml'))
    act(() => result.current.setYamlContent('drivers: [null]'))
    act(() => result.current.handleImportYamlToForm())
    expect(result.current.mode).toBe('yaml')
    expect(result.current.yamlContent).toBe('drivers: [null]')
    expect(result.current.statusMsg?.type).toBe('error')
    expect(useConfigStore.getState().workingConfig?.drivers?.[0].name).toBe('d1')
  })

  it('treats continued YAML editing of a form copy as one draft on hot reload', async () => {
    const { result } = await mountSeeded()
    act(() => useConfigStore.getState().updateGlobalField('engine.workers', 3))
    act(() => result.current.requestModeSwitch('yaml'))
    expect(result.current.bridgeTarget).toBeNull()
    const raw = `# keep\n${result.current.yamlContent.replace('info', 'debug')}`
    expect(raw).toContain('workers: 3')
    act(() => result.current.setYamlContent(raw))
    act(() => result.current.handleHotReload())
    expect(result.current.applyGuardOpen).toBe(false)
    await waitFor(() => expect(result.current.yamlDialogProps.preflight.state).toBe('ready'))
    await act(async () => {
      await result.current.handleYamlApplyConfirm()
    })
    expect(result.current.configDirty).toBe(false)
    expect(result.current.editorDirty).toBe(false)
    expect(result.current.yamlContent).toBe(raw)
  })

  it('merges comment-only YAML and independent form edits without a bridge prompt', async () => {
    const { result } = await mountSeeded()
    act(() => {
      result.current.setYamlContent(`# mine\n${SERVER_YAML}`)
      useConfigStore.getState().updateGlobalField('log-level', 'debug')
    })
    act(() => result.current.handleSyncFormToYaml())
    expect(result.current.bridgeTarget).toBeNull()
    expect(result.current.yamlContent).toBe(`# mine\n${YAML_WITH_OTHER_EDIT}`)
  })

  it('tracks a synchronized form submission without leaving a phantom YAML edit', async () => {
    const { result } = await mountSeeded()
    act(() => result.current.requestModeSwitch('yaml'))
    act(() => result.current.setYamlContent(`# note\n${YAML_WITH_OTHER_EDIT}`))
    act(() => result.current.requestModeSwitch('form'))
    act(() => useConfigStore.getState().updateGlobalField('log-level', 'warn'))
    await applyForm(result)
    expect(result.current.yamlContent).toBe(`# note\n${SERVER_YAML.replace('info', 'warn')}`)
    expect(result.current.editorDirty).toBe(false)
    expect(result.current.configDirty).toBe(false)
  })

  it('waits for confirmation after asynchronous file input and ignores canceled loads', async () => {
    const { result } = await mountSeeded()
    const input = {
      target: { files: [new File(['draft: ['], 'config.yaml')], value: 'config.yaml' },
    } as unknown as React.ChangeEvent<HTMLInputElement>
    act(() => {
      result.current.handleFileUpload(input)
      result.current.setYamlContent(`${SERVER_YAML}# just typed`)
    })
    await waitFor(() => expect(result.current.pendingKind).toBe('file'))
    expect(input.target.value).toBe('')
    expect(result.current.yamlContent).toContain('# just typed')
    act(() => result.current.cancelPendingLoad())
    expect(result.current.yamlContent).toContain('# just typed')
    act(() => result.current.handleFileUpload(input))
    await waitFor(() => expect(result.current.pendingKind).toBe('file'))
    act(() => result.current.confirmPendingLoad())
    expect(result.current.yamlContent).toBe('draft: [')
    expect(result.current.statusMsg?.type).toBe('error')
    expect(result.current.mode).toBe('yaml')
  })

  it('downloads the exact visible draft, including incomplete YAML, before the debounce', async () => {
    const { result } = await mountSeeded()
    const create = vi.fn(() => 'blob:test')
    const revoke = vi.fn()
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const url = window.URL
    Object.defineProperties(url, {
      createObjectURL: { configurable: true, value: create },
      revokeObjectURL: { configurable: true, value: revoke },
    })
    try {
      const yaml = `# keep formatting\r\n${SERVER_YAML}edited: [`
      act(() => result.current.requestModeSwitch('yaml'))
      act(() => result.current.setYamlContent(yaml))
      act(() => result.current.handleFileDownload())
      expect(clicked).toHaveBeenCalledOnce()
      const blob = (create.mock.calls as unknown as [Blob][])[0][0]
      const text = await new Promise((resolve) => {
        const reader = new FileReader()
        reader.onload = () => resolve(reader.result)
        reader.readAsText(blob)
      })
      expect(text).toBe(yaml)
      await waitFor(() => expect(revoke).toHaveBeenCalledWith('blob:test'))
    } finally {
      clicked.mockRestore()
      Reflect.deleteProperty(url, 'createObjectURL')
      Reflect.deleteProperty(url, 'revokeObjectURL')
    }
  })
})

describe('useConfigCenter — evaporation regression', () => {
  it('a YAML-mode apply does not mark divergent form edits as saved', async () => {
    const { result } = await mountSeeded()

    // The operator edits the form side (engine workers)…
    act(() => {
      useConfigStore.getState().updateGlobalField('engine.workers', 8)
    })
    expect(result.current.configDirty).toBe(true)
    // …then edits DIFFERENT lines in the YAML editor and applies that.
    act(() => {
      result.current.setYamlContent(YAML_WITH_OTHER_EDIT)
    })

    await applyYaml(result)

    // The PUT carried the editor YAML (without the form edit)…
    const payloads = putPayloads()
    expect(payloads).toHaveLength(1)
    expect(payloads[0]).toContain('log-level: debug')
    expect(payloads[0]).not.toContain('workers: 8')

    const s = useConfigStore.getState()
    // …the applied YAML became the saved baseline…
    expect(s.savedConfig?.global?.['log-level']).toBe('debug')
    // …and the form edit was NOT swallowed: it survives as a pending edit
    // with the unsaved-changes banner (dirty) still telling the truth.
    expect(s.workingConfig?.global?.engine?.workers).toBe(8)
    expect(s.dirty).toBe(true)
    expect(result.current.configDirty).toBe(true)
  })

  it('a YAML-mode apply adopts the applied YAML when the form side has no divergent edits', async () => {
    const { result } = await mountSeeded()
    act(() => {
      result.current.setYamlContent(YAML_WITH_OTHER_EDIT)
    })
    await applyYaml(result)
    const s = useConfigStore.getState()
    expect(s.workingConfig?.global?.['log-level']).toBe('debug')
    expect(s.dirty).toBe(false)
  })
})

describe('useConfigCenter — mode-switch bridge', () => {
  it('switching modes with diverged content opens the bridge instead of switching', async () => {
    const { result } = await mountSeeded()
    act(() => {
      result.current.setYamlContent(YAML_WITH_OTHER_EDIT)
      useConfigStore.getState().updateGlobalField('engine.workers', 8)
    })

    act(() => {
      result.current.requestModeSwitch('yaml')
    })
    expect(result.current.bridgeTarget).toBe('yaml')
    expect(
      result.current.bridgeDiff.some(
        (line) => line.type === 'added' && line.text.includes('debug'),
      ),
    ).toBe(true)
    expect(result.current.mode).toBe('form')

    // "Keep form (overwrite YAML)": the editor adopts the working config,
    // so the form edits ARE part of any subsequent YAML apply.
    act(() => {
      result.current.bridgeOverwrite()
    })
    expect(result.current.bridgeTarget).toBeNull()
    expect(result.current.mode).toBe('yaml')
    expect(result.current.yamlContent).toContain('workers: 8')
    expect(result.current.configDirty).toBe(true)
  })

  it('bridgeImport parses the editor YAML into the form side and switches', async () => {
    const { result } = await mountSeeded()
    act(() => {
      useConfigStore.getState().updateGlobalField('engine.workers', 8)
      result.current.setYamlContent(YAML_WITH_OTHER_EDIT)
    })
    act(() => {
      result.current.handleSyncFormToYaml()
    })
    expect(result.current.bridgeTarget).toBe('yaml')

    act(() => {
      result.current.bridgeImport()
    })
    expect(result.current.bridgeTarget).toBeNull()
    expect(result.current.mode).toBe('yaml')
    const s = useConfigStore.getState()
    expect(s.workingConfig?.global?.['log-level']).toBe('debug')
  })

  it('switching modes with consistent content switches directly (no bridge)', async () => {
    const { result } = await mountSeeded()
    act(() => {
      result.current.requestModeSwitch('yaml')
    })
    expect(result.current.bridgeTarget).toBeNull()
    expect(result.current.mode).toBe('yaml')
  })

  it('bridgeCancel keeps the current mode and both states untouched', async () => {
    const { result } = await mountSeeded()
    act(() => {
      result.current.setYamlContent(YAML_WITH_OTHER_EDIT)
      useConfigStore.getState().updateGlobalField('engine.workers', 8)
    })
    act(() => {
      result.current.requestModeSwitch('yaml')
    })
    act(() => {
      result.current.bridgeCancel()
    })
    expect(result.current.bridgeTarget).toBeNull()
    expect(result.current.mode).toBe('form')
    expect(useConfigStore.getState().workingConfig?.global?.engine?.workers).toBe(8)
  })
})

describe('useConfigCenter — hot-reload acknowledgement guard', () => {
  it('hot reload with divergent form edits asks for acknowledgement first', async () => {
    const { result } = await mountSeeded()
    act(() => {
      useConfigStore.getState().updateGlobalField('engine.workers', 8)
    })
    act(() => {
      result.current.setYamlContent(YAML_WITH_OTHER_EDIT)
    })

    act(() => {
      result.current.handleHotReload()
    })
    expect(result.current.applyGuardOpen).toBe(true)
    expect(result.current.yamlApplyOpen).toBe(false)

    act(() => {
      result.current.applyGuardProceed()
    })
    expect(result.current.applyGuardOpen).toBe(false)
    expect(result.current.yamlApplyOpen).toBe(true)
  })

  it('hot reload with consistent content opens the apply dialog directly', async () => {
    const { result } = await mountSeeded()
    act(() => {
      result.current.handleHotReload()
    })
    expect(result.current.applyGuardOpen).toBe(false)
    expect(result.current.yamlApplyOpen).toBe(true)
  })
})

describe('useConfigCenter — seed-failure guard', () => {
  // When GET /configs/raw fails, AppShell's useAutoLoadConfig flips the
  // store to seedStatus 'failed'. The Config Center must then refuse the
  // hot-reload path — the editor still holds DEFAULT_SAMPLE_YAML and a PUT
  // would replace the (unknown) running config with the sample.
  function mockRawFailure() {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = route(input)
      if (url.includes('/configs/raw')) {
        return Promise.resolve(
          new Response('{"error":"backend restarting"}', {
            status: 503,
            headers: { 'content-type': 'application/json' },
          }),
        )
      }
      if (url.includes('/configs') && (init?.method ?? 'GET') === 'PUT') {
        ;(fetchMock as unknown as { putCalls: string[] }).putCalls.push(String(init?.body ?? ''))
        return Promise.resolve(new Response('', { status: 200 }))
      }
      return Promise.resolve(jsonResponse({}))
    })
  }

  it('hot reload is refused while the server config failed to load', async () => {
    mockRawFailure()
    useConfigStore.setState({ seedStatus: 'failed', seedError: 'backend restarting' })
    const wrapper = createWrapper()
    const { result } = renderHook(() => useConfigCenter(), { wrapper })
    // Wait for the failed fetch to settle (editor keeps the sample YAML).
    await waitFor(() => expect(result.current.seedLoadFailed).toBe(true))

    act(() => {
      result.current.handleHotReload()
    })
    expect(result.current.yamlApplyOpen).toBe(false)
    expect(result.current.applyGuardOpen).toBe(false)
    expect(result.current.statusMsg?.type).toBe('error')

    // Even a direct confirm must not PUT.
    await act(async () => {
      await result.current.handleYamlApplyConfirm()
    })
    expect(putPayloads()).toHaveLength(0)
    expect(result.current.statusMsg?.type).toBe('error')
    expect(result.current.yamlApplyOpen).toBe(false)
  })

  it('hot reload works again after the seed is retried successfully', async () => {
    let failing = true
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = route(input)
      if (url.includes('/configs/raw')) {
        return failing
          ? Promise.resolve(
              new Response('{"error":"backend restarting"}', {
                status: 503,
                headers: { 'content-type': 'application/json' },
              }),
            )
          : Promise.resolve(
              new Response(SERVER_YAML, {
                status: 200,
                headers: { 'content-type': 'application/yaml' },
              }),
            )
      }
      if (url.includes('/configs') && (init?.method ?? 'GET') === 'PUT') {
        ;(fetchMock as unknown as { putCalls: string[] }).putCalls.push(String(init?.body ?? ''))
        return Promise.resolve(new Response('', { status: 200 }))
      }
      return Promise.resolve(jsonResponse({}))
    })
    useConfigStore.setState({ seedStatus: 'failed', seedError: 'backend restarting' })
    const wrapper = createWrapper()
    const { result } = renderHook(() => useConfigCenter(), { wrapper })
    await waitFor(() => expect(result.current.seedLoadFailed).toBe(true))

    failing = false
    act(() => {
      result.current.retrySeed()
    })
    await waitFor(() => expect(result.current.yamlContent).toBe(SERVER_YAML))
    await waitFor(() => expect(result.current.seedLoadFailed).toBe(false))

    act(() => {
      result.current.handleHotReload()
    })
    expect(result.current.yamlApplyOpen).toBe(true)
  })
})

describe('useConfigCenter — persistent validation warnings', () => {
  it('warnings land in the persistent result block, not the auto-dismiss strip', async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = route(input)
      if (url.includes('/configs/raw')) {
        return Promise.resolve(
          new Response(SERVER_YAML, {
            status: 200,
            headers: { 'content-type': 'application/yaml' },
          }),
        )
      }
      if (url.includes('/configs/validate')) {
        return Promise.resolve(
          jsonResponse({
            valid: true,
            warnings: ['idle mode: no data source', 'idle mode: no transport'],
          }),
        )
      }
      return Promise.resolve(jsonResponse({ global: { 'log-level': 'info' } }))
    })
    const { result } = await mountSeeded()

    await act(async () => {
      await result.current.handleDryRunValidate()
    })
    // The result must NOT ride the auto-dismissing status strip.
    expect(result.current.statusMsg).toBeNull()
    expect(result.current.dryRunResult).toEqual({
      outcome: 'valid-with-warnings',
      warnings: ['idle mode: no data source', 'idle mode: no transport'],
    })

    // Editing the YAML clears the (now stale) validation result.
    act(() => {
      result.current.setYamlContent(`${SERVER_YAML}# touched\n`)
    })
    expect(result.current.dryRunResult).toBeNull()
  })

  it('a clean success still uses the auto-dismiss status strip', async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = route(input)
      if (url.includes('/configs/raw')) {
        return Promise.resolve(
          new Response(SERVER_YAML, {
            status: 200,
            headers: { 'content-type': 'application/yaml' },
          }),
        )
      }
      if (url.includes('/configs/validate')) {
        return Promise.resolve(jsonResponse({ valid: true, warnings: [] }))
      }
      return Promise.resolve(jsonResponse({ global: { 'log-level': 'info' } }))
    })
    const { result } = await mountSeeded()

    await act(async () => {
      await result.current.handleDryRunValidate()
    })
    expect(result.current.statusMsg?.type).toBe('success')
    expect(result.current.dryRunResult).toBeNull()
  })

  it('a server rejection lands in the persistent result block', async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = route(input)
      if (url.includes('/configs/raw')) {
        return Promise.resolve(
          new Response(SERVER_YAML, {
            status: 200,
            headers: { 'content-type': 'application/yaml' },
          }),
        )
      }
      if (url.includes('/configs/validate')) {
        return Promise.resolve(jsonResponse({ valid: false, error: 'bad config: no rules' }))
      }
      return Promise.resolve(jsonResponse({ global: { 'log-level': 'info' } }))
    })
    const { result } = await mountSeeded()

    await act(async () => {
      await result.current.handleDryRunValidate()
    })
    expect(result.current.dryRunResult).toEqual({
      outcome: 'invalid',
      error: 'bad config: no rules',
    })
    expect(result.current.statusMsg).toBeNull()
  })
})

describe('useConfigCenter — log-level patch does not clobber the editor', () => {
  // Stateful mock: the overview reflects whatever level was last PATCHed,
  // like the real backend would after a successful PATCH /configs.
  function mockPatchAwareRaw() {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = route(input)
      const method = init?.method ?? 'GET'
      if (url.includes('/configs/raw')) {
        return Promise.resolve(
          new Response(SERVER_YAML.replace('info', patchLevel), {
            headers: {
              'content-type': 'application/yaml',
              ETag: `"${patchLevel}"`,
              'X-Config-Capabilities': 'conditional-patch',
            },
          }),
        )
      }
      if (url.includes('/configs') && method === 'PATCH') {
        expect(new Headers(init?.headers).get('If-Match')).toBe('"info"')
        patchLevel = String(JSON.parse(String(init?.body ?? '{}'))['log-level'] ?? 'info')
        return Promise.resolve(
          new Response(null, { status: 204, headers: { ETag: `"${patchLevel}"` } }),
        )
      }
      return Promise.resolve(jsonResponse({ global: { 'log-level': patchLevel } }))
    })
  }
  let patchLevel = 'info'

  it('PATCH rebases the editor log level without losing raw comments', async () => {
    patchLevel = 'info'
    mockPatchAwareRaw()
    const { result } = await mountSeeded()
    // Let the overview query settle so its (stale) response cannot race the
    // optimistic log-level update below.
    await waitFor(() => expect(result.current.configData).toBeTruthy())
    // Operator has unsaved editor work…
    const editedYaml = `${SERVER_YAML}# my local draft\n`
    act(() => {
      result.current.setYamlContent(editedYaml)
    })

    await act(async () => {
      await result.current.handleLogLevelChange('debug')
    })

    await waitFor(() => expect(result.current.currentLogLevel).toBe('debug'))
    expect(result.current.yamlContent).toBe(editedYaml.replace('info', 'debug'))
    expect(result.current.yamlDialogProps.preflight.etag).toBe('"debug"')
    // …and the store baseline reflects the live server value.
    const s = useConfigStore.getState()
    expect(s.savedConfig?.global?.['log-level']).toBe('debug')
    expect(s.workingConfig?.global?.['log-level']).toBe('debug')
    expect(s.dirty).toBe(false)
  })

  it('PATCH keeps a pending form-side log-level edit visible', async () => {
    patchLevel = 'info'
    mockPatchAwareRaw()
    const { result } = await mountSeeded()
    await waitFor(() => expect(result.current.configData).toBeTruthy())
    // User has an unapplied log-level edit on the form side…
    act(() => {
      useConfigStore.getState().updateGlobalField('log-level', 'warn')
    })

    await act(async () => {
      await result.current.handleLogLevelChange('debug')
    })
    const s = useConfigStore.getState()
    expect(s.savedConfig?.global?.['log-level']).toBe('debug')
    expect(s.workingConfig?.global?.['log-level']).toBe('warn')
    expect(s.dirty).toBe(true)
  })
})

describe('useConfigCenter — template/file load confirmation', () => {
  // The editor-dirty check compares the DEBOUNCED editor content; wait for
  // the debounce to flush after the auto-load before asserting the gate.
  async function settleDebounce() {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350))
    })
  }

  it('a template load with pending edits waits for the discard confirmation', async () => {
    const { result } = await mountSeeded()
    await settleDebounce()
    act(() => {
      useConfigStore.getState().updateGlobalField('engine.workers', 8)
    })

    const template = CONFIG_TEMPLATES[0]!
    act(() => {
      result.current.handleLoadTemplate(template)
    })
    // Confirm dialog open; nothing replaced yet.
    expect(result.current.loadConfirmOpen).toBe(true)
    expect(result.current.yamlContent).toBe(SERVER_YAML)

    act(() => {
      result.current.confirmPendingLoad()
    })
    expect(result.current.loadConfirmOpen).toBe(false)
    // The template replaces the discarded draft without replacing API access.
    expect(result.current.yamlContent).not.toBe(SERVER_YAML)
    expect(result.current.yamlContent).toContain('node-01')
  })

  it('a template load without pending edits applies directly', async () => {
    const { result } = await mountSeeded()
    await settleDebounce()
    const template = CONFIG_TEMPLATES[0]!
    act(() => {
      result.current.handleLoadTemplate(template)
    })
    expect(result.current.loadConfirmOpen).toBe(false)
    expect(result.current.yamlContent).not.toBe(SERVER_YAML)
  })

  it.each(CONFIG_TEMPLATES)('keeps the server API on template import: $id', async (template) => {
    const { result } = await mountSeeded()
    act(() => result.current.handleLoadTemplate(template))
    expect(result.current.yamlContent).not.toContain('REPLACE_ME_WITH_A_STRONG_SECRET')
    expect(parseConfigYaml(result.current.yamlContent).global?.api).toEqual({
      listen: '0.0.0.0:9090',
      secret: 'test-secret',
    })
    expect(putPayloads()).toHaveLength(0)
  })

  it.each([
    'global: { log-level: warn }',
    `global: { api: { listen: "127.0.0.1:8091", secret: "\${API_KEY}", tls-cert: cert, tls-key: key } }`,
  ])('never enables an absent API or drops TLS and environment references: %s', async (yaml) => {
    const { result } = await mountSeeded()
    act(() => {
      useConfigStore.getState().replaceFromServer(yaml, '"current"')
      result.current.handleLoadTemplate(CONFIG_TEMPLATES[0]!)
    })
    expect(parseConfigYaml(result.current.yamlContent).global?.api).toEqual(
      parseConfigYaml(yaml).global?.api,
    )
    expect(result.current.yamlDialogProps.preflight.etag).toBe('"current"')
    expect(putPayloads()).toHaveLength(0)
  })

  it('cancel leaves pending edits and the editor untouched', async () => {
    const { result } = await mountSeeded()
    await settleDebounce()
    act(() => {
      useConfigStore.getState().updateGlobalField('engine.workers', 8)
    })
    act(() => {
      result.current.handleLoadTemplate(CONFIG_TEMPLATES[0]!)
    })
    act(() => {
      result.current.cancelPendingLoad()
    })
    expect(result.current.loadConfirmOpen).toBe(false)
    expect(result.current.yamlContent).toBe(SERVER_YAML)
    expect(useConfigStore.getState().workingConfig?.global?.engine?.workers).toBe(8)
  })
})

describe('useConfigCenter — diff baseline is the saved server config', () => {
  it('diffBaselineYaml follows the saved baseline, not a per-session variable', async () => {
    const { result } = await mountSeeded()
    expect(result.current.diffBaselineYaml).toBeTruthy()
    expect(result.current.diffBaselineYaml).toContain('d1')

    // Edit the editor → diff computed against the server baseline.
    act(() => {
      result.current.setYamlContent(`${YAML_WITH_OTHER_EDIT}# extra line\n`)
    })
    await waitFor(() => expect(result.current.hasDiffChanges).toBe(true))
    expect(result.current.diffLines.some((l) => l.type === 'added')).toBe(true)
  })
})

describe('useConfigCenter — server validate gates the YAML apply', () => {
  it('a server dry-run rejection blocks the PUT with the server message', async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = route(input)
      const method = init?.method ?? 'GET'
      if (url.includes('/configs/raw')) {
        return Promise.resolve(
          new Response(SERVER_YAML, {
            status: 200,
            headers: { 'content-type': 'application/yaml' },
          }),
        )
      }
      if (url.includes('/configs/validate')) {
        return Promise.resolve(
          jsonResponse({ valid: false, error: 'config validation failed: no transports' }),
        )
      }
      if (url.includes('/configs') && method === 'PUT') {
        ;(fetchMock as unknown as { putCalls: string[] }).putCalls.push(String(init?.body ?? ''))
        return Promise.resolve(new Response('', { status: 200 }))
      }
      return Promise.resolve(jsonResponse({}))
    })
    const { result } = await mountSeeded()
    act(() => {
      result.current.setYamlContent(YAML_WITH_OTHER_EDIT)
    })

    await previewYaml(result, 'error')
    await act(async () => {
      await result.current.handleYamlApplyConfirm()
    })
    expect(putPayloads()).toHaveLength(0)
    expect(result.current.yamlApplyError).toContain('no transports')
    // The editor edits stay pending — nothing was applied.
    expect(useConfigStore.getState().dirty).toBe(false)
  })

  it('server warnings surface on the apply dialog and the PUT proceeds', async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = route(input)
      const method = init?.method ?? 'GET'
      if (url.includes('/configs/raw')) {
        return Promise.resolve(
          new Response(SERVER_YAML, {
            status: 200,
            headers: { 'content-type': 'application/yaml' },
          }),
        )
      }
      if (url.includes('/configs/validate')) {
        return Promise.resolve(jsonResponse({ valid: true, warnings: ['idle mode: no transport'] }))
      }
      if (url.includes('/configs') && method === 'PUT') {
        ;(fetchMock as unknown as { putCalls: string[] }).putCalls.push(String(init?.body ?? ''))
        return Promise.resolve(new Response('', { status: 200 }))
      }
      return Promise.resolve(jsonResponse({}))
    })
    const { result } = await mountSeeded()
    act(() => {
      result.current.setYamlContent(YAML_WITH_OTHER_EDIT)
    })

    await previewYaml(result)
    expect(putPayloads()).toHaveLength(0)
    expect(result.current.yamlApplyWarnings).toContain('idle mode: no transport')
    await act(async () => {
      await result.current.handleYamlApplyConfirm()
    })
    expect(putPayloads()).toHaveLength(1)
  })
})
