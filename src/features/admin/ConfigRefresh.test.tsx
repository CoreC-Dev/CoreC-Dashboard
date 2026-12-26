// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { setActiveConnection } from '@/api/activeConnection'
import { DriversPage } from '@/features/admin/DriversPage'
import { RulesPage } from '@/features/admin/RulesPage'
import { TransportsPage } from '@/features/admin/TransportsPage'
import { useConfigCenter } from '@/hooks/useConfigCenter'
import i18n from '@/i18n'
import { useConfigStore } from '@/stores/configStore'
import { useConnectionStore } from '@/stores/connectionStore'

const yaml = `global:
  log-level: info
  api:
    listen: 127.0.0.1:9090
    secret: test-secret
`
let server: { yaml: string; etag: string; capability: string }
const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  const path = new URL(url).pathname
  if (init?.method === 'PUT' || init?.method === 'PATCH') {
    server.yaml =
      init.method === 'PUT' ? JSON.parse(String(init.body)).payload : yaml.replace('info', 'debug')
    server.etag = '"applied"'
    return new Response(null, { status: 204, headers: { ETag: server.etag } })
  }
  if (path === '/configs/validate')
    return Response.json({ valid: true, warnings: ['management API at risk'] })
  if (path === '/configs/raw')
    return new Response(server.yaml, {
      headers: { ETag: server.etag, 'X-Config-Capabilities': server.capability },
    })
  if (path === '/configs') return Response.json({ global: { 'log-level': 'info' } })
  return Response.json({ [path.slice(1)]: [] })
})

let client: QueryClient
function Wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/corec/test/admin']}>
        <Routes>
          <Route path="/corec/:id/admin" element={children} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

beforeAll(async () => {
  await i18n.changeLanguage('en')
})

beforeEach(() => {
  server = { yaml, etag: '"base"', capability: 'conditional-patch' }
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  vi.spyOn(client, 'invalidateQueries')
  vi.stubGlobal('fetch', fetchMock)
  setActiveConnection({
    instanceId: 'test',
    baseUrl: 'http://test',
    secret: '',
    useProxy: 'direct',
  })
  useConnectionStore.getState().setConnected(true)
})

afterEach(() => {
  cleanup()
  client.clear()
  useConnectionStore.getState().setConnected(false)
  useConfigStore.getState().reset()
  setActiveConnection(null)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function waitForBaseline(key: string) {
  await waitFor(() => {
    expect(client.getQueryData([key])).toBeDefined()
    expect(useConfigStore.getState().workingETag).toBe('"base"')
  })
  fetchMock.mockClear()
}

async function expectSingleRefresh(key: string, method: 'PUT' | 'PATCH', verified = true) {
  await waitFor(() => {
    expect(useConfigStore.getState().savedConfig?.global?.['log-level']).toBe(
      verified ? 'debug' : 'info',
    )
    expect(client.getQueryState(['configsRaw'])?.isInvalidated).toBe(false)
    expect(client.isMutating() + client.isFetching()).toBe(0)
  })
  const requests = fetchMock.mock.calls.map(
    ([url, init]) => `${init?.method ?? 'GET'} ${new URL(url).pathname}`,
  )
  const writes = method === 'PUT' ? ['POST /configs/validate', 'PUT /configs'] : ['PATCH /configs']
  expect(requests.toSorted()).toEqual([...writes, `GET /${key}`, 'GET /configs/raw'].sort())
  const invalidations = vi.mocked(client.invalidateQueries).mock.calls
  for (const target of [key, 'configsRaw']) {
    expect(invalidations.filter(([filters]) => filters?.queryKey?.[0] === target)).toHaveLength(1)
  }
  const write = fetchMock.mock.calls.find(([, init]) => init?.method === method)
  expect(new Headers(write?.[1]?.headers).get('If-Match')).toBe('"base"')
}

it.each([
  ['drivers', DriversPage],
  ['transports', TransportsPage],
  ['rules', RulesPage],
] as const)('Apply refreshes %s and raw config once', async (key, Page) => {
  render(<Page />, { wrapper: Wrapper })
  await waitForBaseline(key)
  act(() => useConfigStore.getState().updateGlobalField('log-level', 'debug'))
  const buttons = screen.getAllByRole('button', { name: 'Apply Changes' })
  expect(buttons).toHaveLength(2)
  fireEvent.click(buttons[0])
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
  expect(fetchMock).toHaveBeenCalledTimes(1)
  expect(fetchMock.mock.calls[0][0]).toContain('/configs/validate')
  fetchMock.mockClear()
  fireEvent.click(buttons[1])
  const confirm = await screen.findByRole('button', { name: 'Confirm & hot-reload' })
  await waitFor(() => expect(confirm).toBeEnabled())
  fireEvent.click(confirm)
  await expectSingleRefresh(key, 'PUT')
})

async function mountCenter() {
  const { result } = renderHook(() => useConfigCenter(), { wrapper: Wrapper })
  await waitForBaseline('configs')
  return result
}

it('form Apply refreshes the config overview and raw config once', async () => {
  const result = await mountCenter()
  act(() => {
    useConfigStore.getState().updateGlobalField('log-level', 'debug')
    result.current.openApplyDialog()
  })
  await waitFor(() => expect(result.current.applyDialogProps.preflight.state).toBe('ready'))
  await act(() => result.current.applyDialogProps.onConfirm())
  await expectSingleRefresh('configs', 'PUT')
})

it('YAML Apply refreshes the config overview and raw config once', async () => {
  const result = await mountCenter()
  act(() => result.current.setYamlContent(yaml.replace('info', 'debug')))
  act(() => result.current.handleHotReload())
  await waitFor(() => expect(result.current.yamlDialogProps.preflight.state).toBe('ready'))
  expect(result.current.yamlApplyWarnings).toEqual(['management API at risk'])
  expect(fetchMock).toHaveBeenCalledTimes(1)
  await act(() => result.current.handleYamlApplyConfirm())
  await expectSingleRefresh('configs', 'PUT')
})

it('log-level PATCH refreshes the config overview and raw config once', async () => {
  const result = await mountCenter()
  await act(() => result.current.handleLogLevelChange('debug'))
  await expectSingleRefresh('configs', 'PATCH')
})

it('defers invalidated reads until reconnect without advancing an unverified version', async () => {
  const result = await mountCenter()
  act(() => useConnectionStore.getState().setConnected(false))
  await act(() => result.current.handleLogLevelChange('debug'))
  expect(fetchMock).toHaveBeenCalledTimes(1)
  act(() => useConnectionStore.getState().setConnected(true))
  await expectSingleRefresh('configs', 'PATCH', false)
  expect(useConfigStore.getState().workingETag).toBe('"base"')
})

it('skips identical and YAML-only reviews and revokes a checked edit when reverted', async () => {
  const result = await mountCenter()
  act(() => result.current.handleHotReload())
  expect(result.current.yamlApplyError).toMatch(/No effective configuration changes/)
  await act(() => result.current.handleYamlApplyConfirm())
  const reformatted = `# preserve\nglobal: {api: {secret: "test-secret", listen: '127.0.0.1:9090'}, log-level: info}\n`
  act(() => result.current.setYamlContent(reformatted))
  expect(result.current.yamlApplyError).toMatch(/No effective configuration changes/)
  await act(() => result.current.handleYamlApplyConfirm())
  expect(fetchMock).not.toHaveBeenCalled()

  const changed = reformatted.replace('info', 'debug')
  act(() => result.current.setYamlContent(changed))
  await waitFor(() => expect(result.current.yamlDialogProps.preflight.state).toBe('ready'))
  const stale = result.current.handleYamlApplyConfirm
  act(() => result.current.setYamlContent(reformatted))
  expect(result.current.yamlApplyError).toMatch(/No effective configuration changes/)
  await act(() => stale())
  await act(() => result.current.handleYamlApplyConfirm())
  expect(fetchMock).toHaveBeenCalledTimes(1)
  expect(fetchMock.mock.calls[0][0]).toContain('/configs/validate')
  expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).payload).toBe(changed)
  expect(result.current.yamlContent).toBe(reformatted)
})

it('revalidates an edited YAML preview and submits only the reviewed bytes with the original ETag', async () => {
  const result = await mountCenter()
  act(() => result.current.setYamlContent(`${yaml.replace('info', 'warn')}# v1\n`))
  act(() => result.current.handleHotReload())
  await waitFor(() => expect(result.current.yamlDialogProps.preflight.state).toBe('ready'))
  const stale = result.current.handleYamlApplyConfirm
  const final = `# v2\nglobal: {api: {listen: 127.0.0.1:9090, secret: 'test-secret'}, log-level: debug}\n`
  act(() => result.current.setYamlContent(final))
  await act(() => stale())
  await waitFor(() => expect(result.current.yamlDialogProps.preflight.state).toBe('ready'))
  expect(fetchMock.mock.calls.map(([, init]) => init?.method)).toEqual(['POST', 'POST'])
  await act(() => result.current.handleYamlApplyConfirm())
  const checked = fetchMock.mock.calls[1][1]
  const put = fetchMock.mock.calls[2][1]
  expect(put?.method).toBe('PUT')
  for (const req of [checked, put]) {
    expect(new Headers(req?.headers).get('If-Match')).toBe('"base"')
    expect(JSON.parse(String(req?.body)).payload).toBe(final)
  }
})

it('advances unrelated form and YAML drafts only after a verified conditional PATCH', async () => {
  const result = await mountCenter()
  act(() => {
    useConfigStore.getState().updateGlobalField('engine.workers', 8)
    result.current.setYamlContent(`# keep\n${yaml}`)
  })
  await act(() => result.current.handleLogLevelChange('debug'))
  await expectSingleRefresh('configs', 'PATCH')
  expect(useConfigStore.getState()).toMatchObject({
    dirty: true,
    workingETag: '"applied"',
    workingConfig: { global: { 'log-level': 'debug', engine: { workers: 8 } } },
  })
  expect(result.current.yamlContent).toBe(`# keep\n${server.yaml}`)
  expect(result.current.yamlDialogProps.preflight.etag).toBe('"applied"')
  act(() => result.current.openApplyDialog())
  await waitFor(() => expect(result.current.applyDialogProps.preflight.state).toBe('ready'))
  await act(() => result.current.applyDialogProps.onConfirm())
  const write = fetchMock.mock.calls.find(([, init]) => init?.method === 'PUT')
  expect(new Headers(write?.[1]?.headers).get('If-Match')).toBe('"applied"')
  expect(String(write?.[1]?.body)).toContain('workers: 8')
})

it('keeps an overlapping log-level edit on its original version', async () => {
  const result = await mountCenter()
  act(() => {
    useConfigStore.getState().updateGlobalField('log-level', 'warn')
    result.current.setYamlContent(yaml.replace('info', 'warn'))
  })
  await act(() => result.current.handleLogLevelChange('debug'))
  expect(useConfigStore.getState()).toMatchObject({
    workingETag: '"base"',
    savedETag: '"applied"',
    dirty: true,
    workingConfig: { global: { 'log-level': 'warn' } },
  })
  expect(result.current.yamlContent).toContain('log-level: warn')
  expect(result.current.yamlDialogProps.preflight.etag).toBe('"base"')
})

it('does not adopt a third party version returned by the PATCH read-back', async () => {
  const result = await mountCenter()
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 204, headers: { ETag: '"mine"' } }))
  server.etag = '"theirs"'
  server.yaml = yaml.replace('info', 'debug')
  await act(() => result.current.handleLogLevelChange('debug'))
  expect(result.current.statusMsg?.text).toMatch(/could not be verified/)
  expect(useConfigStore.getState().workingETag).toBe('"base"')
  expect(result.current.yamlDialogProps.preflight.etag).toBe('"base"')
})

it('cannot dispatch a PATCH captured in a different session', async () => {
  const result = await mountCenter()
  const change = result.current.handleLogLevelChange
  setActiveConnection({ instanceId: 'other', baseUrl: 'http://other', secret: '' })
  await act(() => change('debug'))
  expect(fetchMock).not.toHaveBeenCalled()
})

it('does not retry or advance either baseline on a rejected PATCH', async () => {
  const result = await mountCenter()
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 412 }))
  await act(() => result.current.handleLogLevelChange('debug'))
  expect(result.current.statusMsg?.text).toMatch(/Your draft is intact/)
  expect(fetchMock).toHaveBeenCalledTimes(1)
  expect(useConfigStore.getState()).toMatchObject({ workingETag: '"base"', savedETag: '"base"' })
  expect(result.current.yamlContent).toBe(yaml)
})

it('refuses unsafe PATCH on an older server', async () => {
  server.capability = ''
  const result = await mountCenter()
  await act(() => result.current.handleLogLevelChange('debug'))
  expect(result.current.statusMsg?.text).toMatch(/Upgrade the server/)
  expect(fetchMock).not.toHaveBeenCalled()
})
