// @ts-expect-error — Vitest runs in Node; the browser project omits Node types.
import { readFileSync } from 'node:fs'
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { setActiveConnection } from '@/api/activeConnection'
import { getStats, getTransports } from '@/api/endpoints'
import { streamChat } from '@/features/assistant/provider'
import { runDiagnosis } from '@/features/assistant/tasks/diagnosis'
import { DashboardTransports } from '@/features/monitor/DashboardTransports'
import i18n from '@/i18n'
import { diagnosticsSnapshotSchema } from '@/types/diagnostics'

// The Go outage drill writes real authenticated responses. Keep local UI tests
// usable without a sibling checkout or a Go toolchain.
const dir = import.meta.env.COREC_DELIVERY_FIXTURES

vi.mock('@/features/assistant/provider', () => ({
  streamChat: vi.fn(),
  estimateChatRequestBytes: () => 100,
}))

afterEach(() => {
  cleanup()
  setActiveConnection(null)
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it.skipIf(!dir).each([
  { phase: 'outage', primary: 1, fallback_delivered: 1, buffered: 2, replayed: 0 },
  { phase: 'replay', primary: 0, fallback_delivered: 0, buffered: 0, replayed: 2 },
])('renders and diagnoses CoreC $phase receipts', async ({ phase, ...counts }) => {
  const root = phase === 'replay' ? `${dir}/replay` : dir
  const read = (name: string): string => readFileSync(`${root}/${name}.json`, 'utf8')
  const snapshot = diagnosticsSnapshotSchema.parse(JSON.parse(read('diagnostics')))
  const evidence = snapshot.evidence.find((e) => e.subject === 'primary')
  if (!evidence) throw new Error('No primary transport evidence in the drill')
  const connection = { instanceId: 'drill', baseUrl: 'http://localhost', secret: '' }
  setActiveConnection({ ...connection, useProxy: 'direct' })
  vi.stubGlobal('fetch', async (url: string) => {
    const path = new URL(url).pathname
    const name = path === '/diagnostics/snapshot' ? 'diagnostics' : path.slice(1)
    return new Response(read(name), { headers: { 'content-type': 'application/json' } })
  })

  const { transports } = await getTransports()
  const route = transports.find((t) => t.name === 'primary')
  expect(route?.delivery).toMatchObject({ ...counts, dropped: 0, fallback: 'backup' })
  expect((await getStats()).transport_stats?.primary.delivery).toEqual(route?.delivery)
  expect(evidence.values.delivery).toEqual(route?.delivery)
  render(<DashboardTransports transports={transports} />)
  const card = screen.getByRole('heading', { name: 'primary' }).closest('li')
  if (!card) throw new Error('Primary transport not shown')
  for (const [stage, count] of Object.entries(counts)) {
    const label = within(card).getByText(i18n.t(`dashboard.delivery.counts.${stage}`), {
      selector: 'dt',
    })
    expect(label.nextElementSibling).toHaveTextContent(String(count))
  }

  // Only the model is simulated. Check the actual serialized evidence and
  // citation handling rather than assuming fields survive the prompt budget.
  vi.mocked(streamChat).mockResolvedValue({
    content: JSON.stringify({
      summary: phase,
      facts: [{ statement: `replayed: ${counts.replayed}`, evidence_ids: [evidence.id] }],
      hypotheses: [],
      missing_evidence: [],
      next_steps: [],
    }),
    toolCalls: [],
  })
  const result = await runDiagnosis(
    {
      taskId: phase,
      kind: 'diagnose',
      instanceId: connection.instanceId,
      connectionId: connection.baseUrl,
      target: { kind: 'transport', name: 'primary' },
      createdAt: snapshot.captured_at,
    },
    { name: 'drill', model: 'test', baseUrl: 'http://localhost/v1' },
    { signal: new AbortController().signal },
  )
  expect(streamChat).toHaveBeenCalledOnce()
  const prompt = vi.mocked(streamChat).mock.calls[0][1][1].content
  expect(JSON.parse(prompt).evidence).toContainEqual(evidence)
  expect(result.diagnosis?.facts[0].evidence_ids).toEqual([evidence.id])
})
