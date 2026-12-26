import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import { getWriteHistoryFiltered } from '@/api/endpoints'
import { WriteHistoryTable } from '@/components/admin/WriteHistoryTable'
import i18n from '@/i18n'
import { useConnectionStore } from '@/stores/connectionStore'
import { type WriteHistoryResponse, writeHistoryResponseSchema } from '@/types/api'

vi.mock('@/api/endpoints', () => ({ getWriteHistoryFiltered: vi.fn() }))

const locale = i18n.language
const single: WriteHistoryResponse['writes'][number] = {
  timestamp: '2026-01-01T12:00:00Z',
  driver: 'plc',
  device: '',
  tag: 'temp',
  type: 'int16',
  value: 25,
  success: true,
  source: 'api',
  remote: '192.0.2.1:4321',
}

function renderTable(writes: WriteHistoryResponse['writes']) {
  vi.mocked(getWriteHistoryFiltered).mockResolvedValue({ writes, count: writes.length })
  useConnectionStore.getState().setConnected(true)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  render(
    <QueryClientProvider client={client}>
      <WriteHistoryTable />
    </QueryClientProvider>,
  )
  return screen.findByRole('table')
}

afterEach(async () => {
  cleanup()
  useConnectionStore.getState().setConnected(false)
  vi.clearAllMocks()
  await i18n.changeLanguage(locale)
})

it.each([
  { locale: 'en', batch: 'Batch API', command: 'Command', failed: 'Failed' },
  { locale: 'zh-CN', batch: '批量 API', command: '命令', failed: '失败' },
])('distinguishes all write origins in $locale', async ({ locale, batch, command, failed }) => {
  await i18n.changeLanguage(locale)
  const table = await renderTable([
    { ...single, source: 'api-batch', tag: 'speed', success: false, error: 'device busy' },
    single,
    { ...single, source: 'command', tag: 'pump', remote: undefined },
  ])
  const [, batchRow, errorRow, apiRow, commandRow] = within(table).getAllByRole('row')
  expect(within(batchRow).getByRole('cell', { name: batch })).toBeInTheDocument()
  expect(batchRow).toHaveTextContent('plc.speed')
  expect(batchRow).toHaveTextContent(failed)
  expect(batchRow).toHaveTextContent('192.0.2.1:4321')
  expect(errorRow).toHaveTextContent('device busy')
  expect(within(apiRow).getByRole('cell', { name: 'API' })).toBeInTheDocument()
  expect(within(commandRow).getByRole('cell', { name: command })).toBeInTheDocument()
  expect(commandRow).toHaveTextContent('—')
})

it.each([
  ['en', 'Result unknown', 'Check the device state'],
  ['zh-CN', '结果待核实', '切勿重复下发'],
])('shows uncertainty separately from failure in %s', async (language, label, guidance) => {
  await i18n.changeLanguage(language)
  const { writes } = writeHistoryResponseSchema.parse({
    count: 1,
    writes: [{ ...single, success: false, outcome_unknown: true, error: 'lost ACK' }],
  })
  const table = await renderTable(writes)
  expect(within(table).getByText(label)).toBeVisible()
  expect(table).toHaveTextContent(guidance)
  expect(table).toHaveTextContent('lost ACK')
  expect(table).not.toHaveTextContent(i18n.t('writeHistory.failed'))
})

it.each([null, 'true', 1, true])(
  'rejects invalid success evidence with outcome_unknown=%j',
  (flag) => {
    expect(() =>
      writeHistoryResponseSchema.parse({
        count: 1,
        writes: [{ ...single, outcome_unknown: flag }],
      }),
    ).toThrow()
  },
)

it.each([true, false])(
  'filters by command and device, explaining whether request ID matched: %s',
  async (exact) => {
    await i18n.changeLanguage('en')
    useConnectionStore.getState().setConnected(true)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
    vi.mocked(getWriteHistoryFiltered).mockResolvedValue({
      writes: [
        { ...single, device: 'A', value: 23, request_id: exact ? 'req-1' : undefined },
        { ...single, device: 'B', value: 24 },
        { ...single, device: 'A', value: 25, request_id: 'req-2' },
      ],
      count: 3,
      total: 4,
      capacity: 1000,
      limit: 100,
      has_more: true,
      persistence_configured: false,
    })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter
          initialEntries={['/?section=writes&request_id=req-1&driver=plc&device=A&tag=temp']}
        >
          <WriteHistoryTable />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const table = await screen.findByRole('table')
    expect(getWriteHistoryFiltered).toHaveBeenCalledWith({
      limit: 100,
      request_id: 'req-1',
      driver: 'plc',
      tag: 'temp',
    })
    expect(
      screen.getByText(exact ? /Matching request ID\./ : /cannot prove this command executed/),
    ).toBeInTheDocument()
    expect(within(table).getAllByRole('row')).toHaveLength(2)
    expect(table).toHaveTextContent('plc.A.temp')
    expect(table).not.toHaveTextContent('req-2')
    expect(screen.getByText(/Latest 100 at most/)).toHaveTextContent('More records retained')
    expect(screen.getByText(/capacity: 1000/)).toHaveTextContent('In memory only')
    fireEvent.click(screen.getByRole('button', { name: 'Clear command filter' }))
    await waitFor(() => expect(getWriteHistoryFiltered).toHaveBeenCalledWith({ limit: 100 }))
  },
)

it('requests 100 attempts and caps the rendered history even if the server returns more', async () => {
  await renderTable(Array.from({ length: 101 }, (_, i) => ({ ...single, tag: `t${i}` })))
  expect(getWriteHistoryFiltered).toHaveBeenCalledWith({ limit: 100 })
  expect(screen.getByText('.t99')).toBeInTheDocument()
  expect(screen.queryByText('.t100')).not.toBeInTheDocument()
})
