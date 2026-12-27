// @ts-expect-error — Vitest runs in Node; the browser project omits Node types.
import { readFileSync } from 'node:fs'
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { setActiveConnection } from '@/api/activeConnection'
import { getStats, getTransports } from '@/api/endpoints'
import { runDiagnosis } from '@/features/assistant/tasks/diagnosis'
import { DashboardTransports } from '@/features/monitor/DashboardTransports'
import i18n from '@/i18n'
import { diagnosticsSnapshotSchema } from '@/types/diagnostics'

// The Go outage drill writes real authenticated responses. Keep local UI tests
// usable without a sibling checkout or a Go toolchain.
const dir = import.meta.env.COREC_DELIVERY_FIXTURES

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
  const instance = diagnosticsSnapshotSchema.parse(JSON.parse(read('diagnostics-instance')))
  const evidence = snapshot.evidence.find(
    (e) => e.subject === 'primary' && e.kind === 'transport_status' && e.scope === 'target',
  )
  if (!evidence) throw new Error('No primary transport evidence in the drill')
  const connection = { instanceId: 'drill', baseUrl: 'http://localhost', secret: '' }
  setActiveConnection({ ...connection, useProxy: 'direct' })
  const prompts: string[] = []
  const queries: string[] = []
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === 'https://model.invalid/v1/chat/completions' && init?.method === 'POST') {
      prompts.push(JSON.parse(String(init.body)).messages[1].content)
      const content = JSON.stringify({
        focus: [{ id: evidence.id, check: 'delivery' }],
      })
      const chunk = { choices: [{ delta: { content }, finish_reason: 'stop' }] }
      return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
        headers: { 'Content-Type': 'text/event-stream' },
      })
    }
    const { pathname: path, search } = new URL(url)
    if (path === '/diagnostics/snapshot') queries.push(search)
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

  const request = {
    taskId: phase,
    kind: 'diagnose',
    instanceId: connection.instanceId,
    connectionId: connection.baseUrl,
    target: { kind: 'transport', name: 'primary' },
    createdAt: snapshot.captured_at,
  } as const
  const provider = { name: 'drill', model: 'test', baseUrl: 'https://model.invalid/v1' }
  const signal = new AbortController().signal
  const beforeSend = vi.fn(async () => 'once' as const)
  expect(instance.evidence.some((e) => e.subject === 'primary' && e.scope === 'instance')).toBe(
    true,
  )
  const unrelated = await runDiagnosis(request, provider, {
    signal,
    beforeSend,
    snapshot: instance,
  })
  expect(unrelated.missingTarget).toBe(true)
  expect(beforeSend).not.toHaveBeenCalled()
  const unapproved = await runDiagnosis(request, provider, { signal, snapshot })
  expect(unapproved.failure).toBe('model_request_failed')
  expect(prompts).toHaveLength(0)

  const result = await runDiagnosis(request, provider, { signal, beforeSend })
  expect(queries).toEqual(['?transport=primary'])
  expect(beforeSend).toHaveBeenCalledOnce()
  expect(prompts).toHaveLength(1)
  expect(JSON.parse(prompts[0]).evidence).toContainEqual(evidence)
  expect(result.diagnosis?.focus).toEqual([{ id: evidence.id, check: 'delivery' }])
  expect(
    result.snapshot.evidence.find((item) => item.id === evidence.id)?.values.delivery,
  ).toMatchObject(counts)
})
