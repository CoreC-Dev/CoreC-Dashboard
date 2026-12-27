// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setActiveConnection } from '@/api/activeConnection'
import { AlertBriefingAction } from '@/components/ai/AlertBriefingAction'
import { BriefingBody } from '@/components/ai/BriefingBody'
import i18n from '@/i18n'
import { briefingSubject, retainBriefingRecords } from '@/lib/briefingRecords'
import type { AiTaskRequest } from '@/types/aiTask'
import type { BriefingSnapshot } from '@/types/briefing'

vi.mock('@/components/ai/AiTaskPanel', () => ({
  AiTaskPanel: ({ request }: { request: AiTaskRequest }) => (
    <output>{JSON.stringify(request)}</output>
  ),
}))

const t = (key: string, opts = {}) => i18n.t(key, opts)
const at = '2026-11-29T09:30:00Z'
const window = { since: '2026-11-29T09:00:00Z', until: '2026-11-29T10:00:00Z' }
const snapshot: BriefingSnapshot = {
  generation: 1,
  captured_at: window.until,
  window,
  complete: false,
  ...retainBriefingRecords(
    [
      {
        source: 'alerts',
        observations: [
          {
            identity: 'A',
            kind: 'alert_active',
            at,
            subject: 'plc-A/temp',
            values: {
              first_fired: '2026-11-28T09:30:00Z',
              last_fired: at,
              lifecycle_count: 132,
              acked_at_capture: true,
            },
          },
          {
            identity: 'A',
            kind: 'alert_acked',
            at,
            subject: 'plc-A/temp',
            values: { rule: 'r1', key: 'r1|plc-A|temp' },
          },
          {
            identity: 'B',
            kind: 'alert_cleared',
            at,
            subject: 'plc-B/temp',
            values: { rule: 'r2' },
          },
        ],
      },
      {
        source: 'write_history',
        has_more: true,
        total: 200,
        observations: [
          {
            identity: 'C',
            kind: 'write',
            at,
            subject: 'plc-C/temp',
            values: { success: false, outcome_unknown: true, error: '<img src=x>' },
          },
        ],
      },
      { source: 'config_audit', reason: 'HTTP 501', observations: [] },
    ],
    window,
  ),
}

beforeEach(async () => {
  await i18n.changeLanguage('en')
  setActiveConnection({ instanceId: 'one', baseUrl: 'http://test', secret: 'test' })
})

afterEach(() => {
  cleanup()
  setActiveConnection(null)
  vi.useRealTimers()
})

describe('handover records', () => {
  it('starts an instance-wide evidence-only request and freezes the chosen window on click', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(window.until))
    render(<AlertBriefingAction />)
    const select = screen.getByRole('combobox', { name: t('aiTask.briefWindow') })
    fireEvent.change(select, { target: { value: '15' } })
    fireEvent.click(screen.getByRole('button', { name: t('aiBrief.start') }))
    vi.advanceTimersByTime(60_000)
    fireEvent.change(select, { target: { value: '1440' } })
    const request = JSON.parse(screen.getByRole('status').textContent!)
    expect(request).toMatchObject({
      kind: 'briefing',
      evidenceOnly: true,
      instanceId: 'one',
      connectionId: 'http://test',
      target: { kind: 'alert', name: 'all' },
      window: { since: '2026-11-29T09:45:00.000Z', until: '2026-11-29T10:00:00.000Z' },
    })
  })

  it('keeps unknown writes and model prose out of the handling record and makes citations expandable', () => {
    const brief = {
      summary: 'B was replayed and recovered.',
      focus: [{ id: 'alerts:2', check: 'alert' as const }],
    }
    const { container } = render(<BriefingBody result={{ snapshot, brief }} />)
    const actions = screen.getByRole('region', { name: t('aiTask.briefKnownActions') })
    expect(actions).toHaveTextContent(t('aiBrief.kind.alert_acked'))
    expect(actions).toHaveTextContent('plc-A/temp')
    expect(actions).not.toHaveTextContent(/plc-B|plc-C|replayed|recovered/)
    const unknown = screen.getByRole('region', { name: t('aiBrief.verify') })
    expect(unknown).toHaveTextContent(t('aiBrief.kind.write_unknown'))
    expect(unknown).not.toHaveTextContent(t('aiBrief.kind.write_failed'))
    expect(container.querySelector('img')).toBeNull()
    const model = screen.getByRole('region', { name: t('aiBrief.interpretation') })
    expect(model).not.toHaveTextContent(brief.summary)
    expect(model).toHaveTextContent(t('aiTask.checks.alert'))
    const citation = within(model).getByText('plc-A/temp').closest('summary')!
    fireEvent.click(citation)
    expect(citation.closest('details')).toHaveAttribute('open')
    expect(citation.closest('details')).toHaveTextContent('r1|plc-A|temp')
  })

  it('keeps literal targets readable in summaries, object bounds and expanded details', () => {
    const device = ' west/"2"\n\u202E<img src=x> '
    const subject = briefingSubject('A', device, 'out')
    expect(subject).toBe('A/" west/\\"2\\"\\n\\u{202e}<img src=x> "/out')
    const data = retainBriefingRecords(
      [
        {
          source: 'dead_letters_engine',
          observations: [
            {
              identity: 'one',
              kind: 'dead_letter',
              at,
              subject,
              receipt: { driver: 'A', device, tag: 'out' },
              values: { queue: 'engine', attempts: 2 },
            },
          ],
        },
      ],
      window,
    )
    const { container } = render(
      <BriefingBody result={{ snapshot: { ...snapshot, ...data }, brief: null }} />,
    )
    const timeline = screen.getByRole('region', { name: t('aiTask.briefTimeline') })
    const summary = within(timeline).getByText(subject).closest('summary')!
    expect(summary).toBeVisible()
    fireEvent.click(summary)
    const details = within(timeline).getByText(/"attempts": 2/)
    expect(JSON.parse(details.textContent!)).toMatchObject({ driver: 'A', device, tag: 'out' })
    const bounds = screen.getByText(t('aiBrief.bounds'), { exact: false })
    fireEvent.click(bounds)
    expect(within(bounds.closest('details')!).getByText(subject)).toBeVisible()
    expect(container.querySelector('img')).toBeNull()
  })

  it.each(['model_request_failed', 'invalid_model_output'] as const)(
    'retains coverage and evidence on %s',
    (failure) => {
      render(<BriefingBody result={{ snapshot, brief: null, failure }} />)
      expect(screen.getByRole('status')).toHaveTextContent(t(`aiBrief.status.${failure}`))
      expect(screen.getByText(t('aiBrief.partial'))).toBeVisible()
      expect(screen.getByText(t('aiBrief.more'))).toBeVisible()
      expect(screen.getByText(/HTTP 501/)).toBeVisible()
      expect(screen.getByRole('region', { name: t('aiBrief.active') })).toHaveTextContent(
        t('aiBrief.preexisting'),
      )
      expect(screen.getByRole('region', { name: t('aiBrief.verify') })).toHaveTextContent(
        'plc-C/temp',
      )
      expect(screen.queryByText(t('aiBrief.interpretation'))).toBeNull()
    },
  )

  it.each(['en', 'zh-CN'])(
    'shows category and object losses without expanding the event list (%s)',
    async (lng) => {
      await i18n.changeLanguage(lng)
      const data = retainBriefingRecords(
        [
          {
            source: 'alerts',
            observations: Array.from({ length: 102 }, (_, i) => ({
              identity: `alert-${i}`,
              kind: 'alert_fired',
              at,
              subject: `plc-${i}/temp`,
              values: { rule: 'r' },
            })),
          },
        ],
        window,
      )
      render(
        <BriefingBody
          result={{ snapshot: { ...snapshot, ...data }, brief: null, skipped: 'evidence_only' }}
        />,
      )
      expect(
        screen.getByText(t('aiBrief.objects', { included: 100, seen: 102, omitted: 2 })),
      ).toBeVisible()
      expect(
        screen.getByText(t('aiBrief.omitted', { items: `${t('aiBrief.kind.alert_fired')} × 2` })),
      ).toBeVisible()
      expect(screen.getByText(t('aiBrief.range', { first: at, last: at }))).toBeVisible()
    },
  )

  it.each([true, false])(
    'distinguishes empty sources from unavailable ones (available=%s)',
    (available) => {
      const { coverage, evidence, partial } = retainBriefingRecords(
        [{ source: 'alerts', reason: available ? undefined : 'timeout', observations: [] }],
        window,
      )
      render(
        <BriefingBody
          result={{
            snapshot: { ...snapshot, coverage, evidence, partial },
            brief: null,
            skipped: 'no_observations',
          }}
        />,
      )
      expect(screen.getByRole('status')).toHaveTextContent(
        t(available ? 'aiBrief.empty' : 'aiBrief.unavailable'),
      )
      expect(screen.queryByText(t('aiTask.briefGenerated'))).toBeNull()
      expect(screen.queryByRole('region', { name: t('aiTask.briefKnownActions') })).toBeNull()
    },
  )
})
