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
const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  const path = new URL(url).pathname
  if (init?.method === 'PUT' || init?.method === 'PATCH') {
    return new Response(null, { status: 204, headers: { ETag: '"applied"' } })
  }
  if (path === '/configs/validate') return Response.json({ valid: true })
  if (path === '/configs/raw') return new Response(yaml, { headers: { ETag: '"base"' } })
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

async function expectSingleRefresh(key: string, method: 'PUT' | 'PATCH') {
  await waitFor(() => {
    expect(useConfigStore.getState().savedConfig?.global?.['log-level']).toBe('debug')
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
  if (method === 'PUT') {
    const put = fetchMock.mock.calls.find(([, init]) => init?.method === 'PUT')
    expect(new Headers(put?.[1]?.headers).get('If-Match')).toBe('"base"')
  }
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
  expect(fetchMock).not.toHaveBeenCalled()
  fireEvent.click(buttons[1])
  fireEvent.click(await screen.findByRole('button', { name: 'Confirm & hot-reload' }))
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
  act(() => result.current.applyDialogProps.onConfirm())
  await expectSingleRefresh('configs', 'PUT')
})

it('YAML Apply refreshes the config overview and raw config once', async () => {
  const result = await mountCenter()
  act(() => result.current.setYamlContent(yaml.replace('info', 'debug')))
  await act(() => result.current.handleYamlApplyConfirm())
  await expectSingleRefresh('configs', 'PUT')
})

it('log-level PATCH refreshes the config overview and raw config once', async () => {
  const result = await mountCenter()
  await act(() => result.current.handleLogLevelChange('debug'))
  await expectSingleRefresh('configs', 'PATCH')
})

it('defers invalidated reads until reconnect when the config queries are disabled', async () => {
  const result = await mountCenter()
  act(() => useConnectionStore.getState().setConnected(false))
  await act(() => result.current.handleLogLevelChange('debug'))
  expect(fetchMock).toHaveBeenCalledTimes(1)
  act(() => useConnectionStore.getState().setConnected(true))
  await expectSingleRefresh('configs', 'PATCH')
})
