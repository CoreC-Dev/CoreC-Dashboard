import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { getWriteHistoryFiltered } from '@/api/endpoints'
import { WriteHistoryTable } from '@/components/admin/WriteHistoryTable'
import i18n from '@/i18n'
import { useConnectionStore } from '@/stores/connectionStore'
import type { WriteHistoryResponse } from '@/types/api'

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

it('requests 100 attempts and caps the rendered history even if the server returns more', async () => {
  await renderTable(Array.from({ length: 101 }, (_, i) => ({ ...single, tag: `t${i}` })))
  expect(getWriteHistoryFiltered).toHaveBeenCalledWith({ limit: 100 })
  expect(screen.getByText('.t99')).toBeInTheDocument()
  expect(screen.queryByText('.t100')).not.toBeInTheDocument()
})
