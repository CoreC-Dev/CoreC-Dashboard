// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setActiveConnection } from '@/api/activeConnection'
import { AlertBriefingAction } from '@/components/ai/AlertBriefingAction'
import { AiTaskProvider } from '@/contexts/AiTaskContext'
import { runAiTask } from '@/features/assistant/tasks/runner'
import i18n from '@/i18n'
import { loadEgressLog } from '@/lib/aiEgress'
import { saveProviders, saveSelectedProvider } from '@/lib/assistantStorage'
import { useAiTaskStore } from '@/stores/aiTaskStore'
import type { BriefingResult } from '@/types/briefing'

const t = (key: string) => i18n.t(key)
const site = 'https://briefing.test'
const model = 'https://model.test/v1'
const button = (key: string) => screen.findByRole('button', { name: t(key) })
const result = () => Object.values(useAiTaskStore.getState().tasks)[0].result as BriefingResult

function mount({ empty = false, configured = true, sameName = false } = {}) {
  if (configured) {
    saveProviders([{ id: 'brief', name: 'fixture', model: 'offline', baseUrl: model }])
    saveSelectedProvider('brief')
  }
  const reads: string[] = []
  const posts: string[] = []
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
  const changes = empty || sameName ? [] : [{ at: ago(1), action: 'patch', keys: ['log-level'] }]
  const alerts = sameName
    ? [
        {
          key: 'high|A|level',
          rule: 'high',
          driver: 'A',
          tag: 'level',
          quality: 0,
          first_fired: ago(91),
          last_fired: ago(8),
          count: 5,
          acked: true,
          acked_at: ago(3),
        },
      ]
    : []
  const write = {
    driver: 'A',
    tag: 'out',
    type: 'string',
    source: 'api',
    value: 'private-value',
    remote: 'private-client',
    account: 'private-account',
    request_id: 'private-request',
  }
  const writes = sameName
    ? [
        { ...write, device: 'east', success: true, timestamp: ago(1) },
        {
          ...write,
          device: 'west',
          success: false,
          timestamp: ago(7),
          outcome_unknown: true,
          error: 'west: private-user timed out',
        },
      ]
    : []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url === `${model}/chat/completions` && init.method === 'POST') {
      posts.push(String(init.body))
      if (posts.length === 1) return new Response('private upstream failure', { status: 503 })
      const content = JSON.stringify({
        focus: [{ id: 'config_audit:1', check: 'change' }],
      })
      const event = JSON.stringify({ choices: [{ delta: { content }, finish_reason: 'stop' }] })
      return new Response(`data: ${event}\n\ndata: [DONE]\n\n`, {
        headers: { 'Content-Type': 'text/event-stream' },
      })
    }
    reads.push(`${init.method ?? 'GET'} ${url}`)
    switch (new URL(url).pathname) {
      case '/alerts':
        return Response.json({
          alerts,
          history: [],
          active_count: alerts.length,
          acked_count: alerts.length,
        })
      case '/write/history':
        return Response.json({ writes, count: writes.length, has_more: false })
      case '/write/failed':
        return Response.json({ failed_writes: [], count: 0 })
      case '/configs/audit':
        return Response.json({ changes, count: changes.length })
      default:
        throw new Error('Unexpected fixture request')
    }
  })
  render(
    <MemoryRouter initialEntries={['/corec/one/monitor/alerts']}>
      <AiTaskProvider runner={runAiTask} followUp={vi.fn()}>
        <AlertBriefingAction />
      </AiTaskProvider>
    </MemoryRouter>,
  )
  fireEvent.click(screen.getByRole('button', { name: t('aiBrief.start') }))
  return { reads, posts, writes }
}

beforeEach(async () => {
  await i18n.changeLanguage('en')
  localStorage.clear()
  sessionStorage.clear()
  useAiTaskStore.getState().reset()
  setActiveConnection({
    instanceId: 'one',
    baseUrl: site,
    secret: 'private-site-token',
    useProxy: 'direct',
  })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  setActiveConnection(null)
  useAiTaskStore.getState().reset()
  localStorage.clear()
  sessionStorage.clear()
})

it('keeps a local briefing usable with no selected model', async () => {
  const { reads, posts } = mount({ configured: false })
  expect(await screen.findByText(t('aiBrief.records'))).toBeVisible()
  expect(screen.getByRole('region', { name: t('aiTask.briefKnownActions') })).toHaveTextContent(
    t('aiBrief.kind.patch'),
  )
  expect(reads).toHaveLength(5)
  expect(posts).toHaveLength(0)
  expect(loadEgressLog()).toEqual([])
})

it('binds same-name writes to their own device, alias and outcome across refreshes', async () => {
  const { reads, posts, writes } = mount({ sameName: true })
  expect(await screen.findByText(t('aiBrief.records'))).toBeVisible()
  const region = (key: string) => screen.getByRole('region', { name: t(key) })
  const active = region('aiBrief.active')
  expect(active).toHaveTextContent('A/level')
  expect(active).toHaveTextContent(t('aiBrief.acked'))
  const actions = region('aiTask.briefKnownActions')
  expect(within(actions).getByText('A/east/out')).toBeVisible()
  expect(actions).toHaveTextContent(t('aiBrief.kind.write_succeeded'))
  expect(actions).not.toHaveTextContent('west')
  const unknown = region('aiBrief.verify')
  expect(within(unknown).getByText('A/west/out')).toBeVisible()
  expect(unknown).toHaveTextContent(t('aiBrief.kind.write_unknown'))
  expect(unknown).not.toHaveTextContent('east')
  const timeline = region('aiTask.briefTimeline')
  const [west, east] = within(timeline).getAllByRole('listitem')
  expect(west.querySelector('summary')).toHaveTextContent(
    `${t('aiBrief.kind.write_unknown')} · A/west/out`,
  )
  expect(east.querySelector('summary')).toHaveTextContent(
    `${t('aiBrief.kind.write_succeeded')} · A/east/out`,
  )
  expect(east).toHaveTextContent('write_history#1')
  expect(west).toHaveTextContent('write_history#2')
  expect(posts).toHaveLength(0)
  fireEvent.click(await button('aiTask.interpret'))
  fireEvent.click(await button('aiTask.egressOnce'))
  await screen.findByText(t('aiBrief.status.model_request_failed'))
  expect(posts).toHaveLength(1)
  expect(posts[0]).not.toMatch(/east|west|private-|briefing\.test|localReceipts/)
  const payload = JSON.parse(JSON.parse(posts[0]).messages[1].content)
  expect(payload.evidence).toEqual(result().snapshot.evidence)
  expect(payload.evidence).toMatchObject([
    { subject: 'A/device#1/out', values: { device_alias: 'device#1', success: true } },
    { subject: 'A/device#2/out', values: { device_alias: 'device#2', outcome_unknown: true } },
    { subject: 'A/level', values: { acked_at_capture: true } },
  ])
  const first = result().snapshot
  writes.reverse()
  fireEvent.click(await button('aiTask.refreshEvidence'))
  await waitFor(() => expect(result().snapshot).not.toBe(first))
  const previous = screen.getByText(t('aiTask.previous'), { exact: false }).closest('details')!
  fireEvent.click(previous.querySelector('summary')!)
  const summaries = screen.getAllByText('A/east/out').map((label) => label.closest('summary'))
  expect(summaries.find((row) => row && previous.contains(row))).toHaveTextContent(
    'write_history#1',
  )
  expect(summaries.find((row) => row && !previous.contains(row))).toHaveTextContent(
    'write_history#2',
  )
  expect(reads).toHaveLength(10)
  expect(posts).toHaveLength(1)
  expect(JSON.stringify(loadEgressLog())).not.toMatch(/east|west|private-/)
})

it('offers no interpretation on a five-source empty window', async () => {
  const { reads, posts } = mount({ empty: true })
  expect(await screen.findByText(t('aiBrief.empty'))).toBeVisible()
  expect(screen.queryByRole('button', { name: t('aiTask.interpret') })).toBeNull()
  expect(reads).toHaveLength(5)
  expect(posts).toHaveLength(0)
  expect(loadEgressLog()).toEqual([])
})

it('reuses the same handover through refusal, model failure and explicit retry, logging once per attempt', async () => {
  const { reads, posts } = mount()
  expect(await screen.findByText(t('aiBrief.records'))).toBeVisible()
  const { snapshot } = result()
  expect(snapshot.evidence).toHaveLength(1)
  expect(posts).toHaveLength(0)
  fireEvent.click(await button('aiTask.interpret'))
  fireEvent.click(await button('aiTask.egressCancel'))
  await screen.findByText(t('aiTask.cancelled'))
  expect(result().snapshot).toBe(snapshot)
  expect(posts).toHaveLength(0)
  fireEvent.click(await button('aiTask.interpret'))
  fireEvent.click(await button('aiTask.egressOnce'))
  expect(await screen.findByText(t('aiBrief.status.model_request_failed'))).toBeVisible()
  expect(screen.queryByText(/private upstream failure/)).toBeNull()
  expect(result().snapshot).toBe(snapshot)
  expect(posts).toHaveLength(1)
  fireEvent.click(await button('aiTask.retryModel'))
  fireEvent.click(await button('aiTask.egressOnce'))
  expect(await screen.findByText(t('aiTask.checks.change'))).toBeVisible()
  expect(result().snapshot).toBe(snapshot)
  expect(reads).toHaveLength(5)
  expect(reads.every((read) => read.startsWith(`GET ${site}/`))).toBe(true)
  expect(posts).toHaveLength(2)
  expect(posts[0]).toBe(posts[1])
  expect(posts[0]).not.toMatch(/private-site-token|briefing\.test|"tools"/)
  const log = loadEgressLog()
  expect(log.map((entry) => entry.status)).toEqual(['completed', 'failed', 'declined'])
  expect(log.every((entry) => entry.kind === 'briefing' && entry.taskId === log[0].taskId)).toBe(
    true,
  )
})
