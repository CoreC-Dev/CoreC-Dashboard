// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { setActiveConnection } from '@/api/activeConnection'
import { TagExplorerPage } from '@/features/monitor/TagExplorerPage'
import i18n from '@/i18n'
import { InstanceRoute } from '@/test/InstanceRoute'
import { connectWrites, mockWriteServer } from '@/test/writeServer'

vi.mock('@/api/websocket', () => ({
  CoreCWebSocket: class {
    destroy() {}
  },
}))
vi.mock('@/hooks/useTrendChart', () => ({ useTrendChart: vi.fn() }))
vi.setConfig({ testTimeout: 15_000 })
configure({ asyncUtilTimeout: 4000 })
let server: ReturnType<typeof mockWriteServer>
let conn: ReturnType<typeof connectWrites>
beforeAll(async () => {
  await i18n.changeLanguage('en')
})
beforeEach(() => {
  conn = connectWrites()
  server = mockWriteServer()
  Object.assign(server.points[2], { metadata: { unit: '°C' } })
})
afterEach(() => {
  cleanup()
  setActiveConnection(null)
  vi.unstubAllGlobals()
})

async function details(tag = /Details.*plc2.*temp/) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <InstanceRoute page="monitor/tags">
        <TagExplorerPage />
      </InstanceRoute>
    </QueryClientProvider>,
  )
  fireEvent.click(await screen.findByRole('button', { name: tag }))
}
async function edit(tag?: RegExp) {
  await details(tag)
  const write = await screen.findByRole('button', { name: 'Write' })
  write.focus()
  fireEvent.click(write)
  return within(await screen.findByRole('dialog'))
}
async function preview() {
  const form = await edit()
  fireEvent.change(form.getByRole('textbox', { name: /New Target Value/ }), {
    target: { value: ' 12.5 ' },
  })
  fireEvent.click(form.getByRole('button', { name: 'Next: confirm write' }))
  return within(await screen.findByRole('alertdialog'))
}

describe('Tag Explorer write through the real preview, confirmation and API', () => {
  it('shows station, exact values, time, unit and engineering mode; Next and Cancel never post', async () => {
    const confirm = await preview()
    const dialog = screen.getByRole('alertdialog')
    expect(dialog).toHaveTextContent(conn.baseUrl)
    expect(dialog).toHaveTextContent('inst-1')
    expect(dialog).toHaveTextContent('[plc2] temp = 12.5 (float32)')
    expect(dialog).toHaveTextContent('10 °C')
    expect(dialog).toHaveTextContent(new Date(server.points[2].timestamp).toLocaleString())
    expect(dialog).toHaveTextContent(i18n.t('write.engineering'))
    const cancel = confirm.getByRole('button', { name: 'Cancel' })
    await waitFor(() => expect(cancel).toHaveFocus())
    expect(server.post).not.toHaveBeenCalled()
    fireEvent.click(cancel)
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.getByRole('textbox')).toHaveValue(' 12.5 ')
    expect(server.post).not.toHaveBeenCalled()
  })

  it('submits the exact reviewed value once, shows a driver acknowledgement and a scoped audit link', async () => {
    const confirm = await preview()
    fireEvent.click(confirm.getByRole('button', { name: 'Confirm Write' }))
    expect(await screen.findByText(/Driver confirmed.*not been read back/)).toBeTruthy()
    expect(server.requests).toHaveLength(1)
    expect(server.requests[0].body).toEqual({
      driver: 'plc2',
      tag: 'temp',
      type: 'float32',
      raw: false,
      value: 12.5,
      write_revision: 'installed2',
      request_id: expect.any(String),
    })
    const href = screen.getByRole('link', { name: /View write history/ }).getAttribute('href')
    expect(href).toContain(
      `/corec/inst-1/admin/diagnostics?section=writes&request_id=${server.requests[0].body.request_id}`,
    )
  })

  it('requires a boolean choice and preserves device identity for same-name tags', async () => {
    const form = await edit(/Details.*meter-02/)
    const choice = form.getByRole('combobox', { name: 'New Target Value' })
    expect(choice).toHaveValue('')
    const next = form.getByRole('button', { name: 'Next: confirm write' })
    fireEvent.click(next)
    expect(choice).toHaveAttribute('aria-invalid', 'true')
    expect(choice).toHaveAccessibleDescription('Enter value')
    fireEvent.change(choice, { target: { value: 'true' } })
    fireEvent.click(next)
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('plc1/meter-02')
    expect(dialog).toHaveTextContent('pump = true')
    expect(server.post).not.toHaveBeenCalled()
  })

  it('does not preview on IME composition Enter or a composing form submit', async () => {
    const form = await edit()
    const field = form.getByRole('textbox')
    const before = vi.mocked(fetch).mock.calls.length
    fireEvent.compositionStart(field)
    expect(fireEvent.keyDown(field, { key: 'Enter', isComposing: true })).toBe(false)
    fireEvent.submit(field.closest('form')!)
    fireEvent.compositionEnd(field)
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(before)
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it.each(['refusal', 'rate limited', 'malformed', 'offline'])(
    'handles %s without success or retry and retains the entered value',
    async (failure) => {
      if (failure === 'refusal')
        server.post.mockImplementationOnce(async (request_id) =>
          Response.json({ success: false, error: 'interlocked', request_id }),
        )
      if (failure === 'rate limited')
        server.post.mockResolvedValueOnce(Response.json({ error: 'slow down' }, { status: 429 }))
      if (failure === 'malformed')
        server.post.mockResolvedValueOnce(Response.json({ success: 'true' }))
      if (failure === 'offline') server.post.mockRejectedValueOnce(new TypeError('network error'))
      const confirm = await preview()
      fireEvent.click(confirm.getByRole('button', { name: 'Confirm Write' }))
      const alert = await screen.findByRole('alert')
      expect(alert).toHaveTextContent(
        failure === 'refusal'
          ? /Write refused.*interlocked/
          : failure === 'rate limited'
            ? /Write refused.*slow down/
            : /Result unknown.*audit/,
      )
      expect(within(alert).getByRole('link', { name: /View write history/ })).toBeTruthy()
      expect(screen.getByRole('textbox')).toHaveValue(' 12.5 ')
      expect(screen.queryByText(/Driver confirmed/)).toBeNull()
      expect(server.post).toHaveBeenCalledTimes(1)
      if (failure === 'malformed' || failure === 'offline')
        expect(screen.queryByText('Next: confirm write')).toBeNull()
    },
  )

  it.each(['protected', 'ambiguous', 'partial', 'legacy'])(
    'does not offer a misleading write for %s targets',
    async (kind) => {
      if (kind === 'protected') server.tags[1].protect = 'read-only'
      if (kind === 'ambiguous') server.points[2].device = 'meter-02'
      if (kind === 'partial') server.complete = false
      if (kind === 'legacy') server.drivers[1].write_route = ''
      await details()
      expect(await screen.findByText(/Write blocked|Read-only:/)).toBeTruthy()
      expect(screen.queryByRole('button', { name: 'Write' })).toBeNull()
      expect(server.post).not.toHaveBeenCalled()
    },
  )
})
