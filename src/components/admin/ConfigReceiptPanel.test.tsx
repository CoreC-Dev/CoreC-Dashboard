// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { setActiveConnection } from '@/api/activeConnection'
import { readConfigSnapshot, recordReceipt } from '@/api/hooks/configDocument'
import { ConfigReceiptPanel } from '@/components/admin/ConfigReceiptPanel'
import i18n from '@/i18n'

const request = vi.fn<(url: string, init: RequestInit) => Promise<Response>>()
const target = {
  instanceId: 'test',
  secret: '',
  baseUrl: 'http://test',
  useProxy: 'direct',
} as const
let client: QueryClient
const failed = {
  ETag: '"failed"',
  'X-Config-Capabilities': 'conditional-patch, persist-retry, receipts',
  'X-Config-Apply': 'applied',
  'X-Config-Persistence': 'failed',
  'X-Config-Backup': 'failed',
  'X-Config-Restart': 'global.api, node',
}

beforeAll(async () => {
  await i18n.changeLanguage('en')
})

beforeEach(() => {
  setActiveConnection(target)
  vi.stubGlobal('fetch', request)
  client = new QueryClient({ defaultOptions: { mutations: { retry: 3 } } })
})

afterEach(() => {
  cleanup()
  client.clear()
  vi.unstubAllGlobals()
  request.mockReset()
  setActiveConnection(null)
})

async function mountPanel(overrides: Record<string, string> = {}) {
  request.mockResolvedValueOnce(
    new Response('global: {}', { headers: { ...failed, ...overrides } }),
  )
  const snapshot = await readConfigSnapshot()
  client.setQueryData(['configsRaw'], snapshot)
  request.mockClear()
  render(
    <QueryClientProvider client={client}>
      <ConfigReceiptPanel />
    </QueryClientProvider>,
  )
}

const retryButton = () => screen.getByRole('button', { name: 'Retry saving without reloading' })

it('reports disk and backup failure separately after reopening, and retries only the exact pending save once', async () => {
  await mountPanel()
  expect(screen.getByText(/Reloaded \(except changes pending restart\)/)).toBeVisible()
  expect(screen.getByText('global.api, node')).toBeVisible()
  expect(screen.getByText(/may be lost on restart/)).toBeVisible()
  expect(screen.getByText(/Do not rely on a rollback copy/)).toBeVisible()
  expect(request).not.toHaveBeenCalled()
  request.mockResolvedValueOnce(
    new Response(null, {
      status: 204,
      headers: {
        ...failed,
        'X-Config-Apply': 'not-applied',
        'X-Config-Persistence': 'saved',
        'X-Config-Backup': 'created',
        'X-Config-Backup-Name': '123.yaml',
      },
    }),
  )
  const button = retryButton()
  fireEvent.click(button)
  fireEvent.click(button)
  expect(await screen.findByText('Saved to disk')).toBeVisible()
  expect(screen.getByText(/Save only — no additional reload/)).toBeVisible()
  expect(screen.getByText(/Created 123.yaml/)).toBeVisible()
  expect(screen.queryByText(/may be lost on restart/)).toBeNull()
  expect(request).toHaveBeenCalledTimes(1)
  const [url, init] = request.mock.calls[0]
  expect(url).toBe('http://test/configs/persist')
  expect(init.method).toBe('POST')
  expect(init.body).toBeUndefined()
  expect(new Headers(init.headers).get('If-Match')).toBe('"failed"')
})

it.each([409, 412, 503, 204])(
  'does not repeat or claim an unverified save (HTTP %s)',
  async (status) => {
    await mountPanel()
    request.mockResolvedValueOnce(new Response(null, { status }))
    fireEvent.click(retryButton())
    await waitFor(() =>
      expect(
        screen.getByText(status === 503 ? /Still not saved/ : /Could not confirm this save/),
      ).toBeVisible(),
    )
    expect(screen.queryByText('Saved to disk')).toBeNull()
    if (status === 503) expect(retryButton()).toBeEnabled()
    else expect(retryButton()).toBeDisabled()
    expect(request).toHaveBeenCalledTimes(1)
  },
)

it('does not retarget a retry after reconnecting', async () => {
  await mountPanel()
  setActiveConnection(target)
  fireEvent.click(retryButton())
  expect(request).not.toHaveBeenCalled()
})

it.each([
  [{ 'X-Config-Capabilities': '' }, 'Write failed'],
  [{ 'X-Config-Persistence': 'no-path' }, 'No configuration path'],
  [{ 'X-Config-Persistence': 'runtime-only' }, 'Runtime only — not saved to disk'],
] as const)('offers no retry for %s', async (headers, text) => {
  await mountPanel(headers)
  expect(screen.getByText(text)).toBeVisible()
  expect(screen.queryByRole('button')).toBeNull()
})

it('never equates a successful legacy response with a disk write', () => {
  recordReceipt(client, { etag: '"legacy"' })
  render(
    <QueryClientProvider client={client}>
      <ConfigReceiptPanel />
    </QueryClientProvider>,
  )
  expect(screen.getByText('Save not confirmed')).toBeVisible()
  expect(screen.queryByRole('button')).toBeNull()
})
