// @ts-expect-error — Vitest runs in Node; the browser project omits Node types.
import { readFileSync } from 'node:fs'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { setActiveConnection } from '@/api/activeConnection'
import { collectBriefingEvidence } from '@/api/briefing'
import { getWriteHistoryFiltered } from '@/api/endpoints'
import { WriteHistoryTable } from '@/components/admin/WriteHistoryTable'
import i18n from '@/i18n'
import { useConnectionStore } from '@/stores/connectionStore'

const dir = import.meta.env.COREC_DATA_FIXTURES
const locale = i18n.language
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

afterEach(async () => {
  cleanup()
  client.clear()
  useConnectionStore.getState().setConnected(false)
  setActiveConnection(null)
  vi.unstubAllGlobals()
  await i18n.changeLanguage(locale)
})

it.skipIf(!dir)('renders CoreC write history and preserves source evidence', async () => {
  // TestWriteHistoryContract exports the raw handler response, not a Dashboard fixture.
  const body: string = readFileSync(`${dir}/write-history.json`, 'utf8')
  const instanceId = 'audit'
  const baseUrl = 'http://corec.test'
  setActiveConnection({ instanceId, baseUrl, useProxy: 'direct', secret: 'private-credential' })
  vi.stubGlobal('fetch', async (url: string) => {
    const { pathname } = new URL(url)
    switch (pathname) {
      case '/write/history':
        return new Response(body, { headers: { 'content-type': 'application/json' } })
      case '/alerts':
        return Response.json({ alerts: [], history: [], active_count: 0, acked_count: 0 })
      case '/configs/audit':
        return Response.json({ changes: [], count: 0 })
      case '/write/failed':
        return Response.json({ failed_writes: [], count: 0 })
      default:
        throw new Error(`Unexpected request: ${pathname}`)
    }
  })

  const { writes, count } = await getWriteHistoryFiltered({})
  expect(count).toBe(2)
  expect(writes.map((write) => write.source)).toEqual(['api-batch', 'api'])

  await i18n.changeLanguage('en')
  useConnectionStore.getState().setConnected(true)
  render(
    <QueryClientProvider client={client}>
      <WriteHistoryTable />
    </QueryClientProvider>,
  )
  await screen.findByRole('table')
  for (const write of writes) {
    const name = write.source === 'api-batch' ? 'Batch API' : 'API'
    const row = screen.getByRole('cell', { name }).closest('tr')
    expect(row).toHaveTextContent(`${write.driver}.${write.tag}`)
    expect(row).toHaveTextContent('Failed')
    expect(row).toHaveTextContent(String(write.value))
    expect(row).toHaveTextContent(write.remote!)
    expect(row?.nextElementSibling).toHaveTextContent(write.error!)
  }

  const times = writes.map((write) => Date.parse(write.timestamp))
  const since = new Date(Math.min(...times) - 1000).toISOString()
  const until = new Date(Math.max(...times) + 1000).toISOString()
  const snapshot = await collectBriefingEvidence(
    {
      taskId: 'audit',
      kind: 'briefing',
      instanceId,
      connectionId: baseUrl,
      target: { kind: 'alert', name: 'all' },
      createdAt: until,
      window: { since, until },
    },
    { signal: new AbortController().signal },
  )
  expect(snapshot.coverage.find((entry) => entry.source === 'write_history')).toMatchObject({
    available: true,
    received: count,
    in_window: count,
    included: count,
  })
  expect(snapshot.evidence).toMatchObject(
    writes.map((write) => ({
      source: 'write_history',
      kind: 'write',
      at: write.timestamp,
      subject: `${write.driver}/${write.tag}`,
      values: { source: write.source, success: false },
    })),
  )
  const serialized = JSON.stringify(snapshot)
  expect(serialized).not.toContain('private-credential')
  for (const write of writes) {
    expect(serialized).not.toContain(String(write.value))
    expect(serialized).not.toContain(write.remote!)
  }
})
