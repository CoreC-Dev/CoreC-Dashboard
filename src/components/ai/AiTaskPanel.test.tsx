// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setActiveConnection } from '@/api/activeConnection'
import { AiTaskPanel } from '@/components/ai/AiTaskPanel'
import { DiagnosisBody, ProposalBody, RuleCasesBody } from '@/components/ai/AiTaskResultBodies'
import { DriverAiActions } from '@/components/ai/DriverAiActions'
import { type AiTaskFollower, AiTaskProvider, type AiTaskRunner } from '@/contexts/AiTaskContext'
import i18n from '@/i18n'
import { isHostAllowed } from '@/lib/aiEgress'
import { saveProviders, saveSelectedProvider } from '@/lib/assistantStorage'
import { useAiTaskStore } from '@/stores/aiTaskStore'
import { useConnectionStore } from '@/stores/connectionStore'
import { type AiTaskRequest, MAX_FOLLOW_UPS, SNAPSHOT_MAX_AGE_MS } from '@/types/aiTask'
import type { DiagnosisResult } from '@/types/diagnosis'

const t = (key: string) => i18n.t(key)
const request: AiTaskRequest = {
  taskId: 'task',
  kind: 'diagnose',
  instanceId: 'i1',
  connectionId: 'http://127.0.0.1',
  target: { kind: 'driver', name: 'plc' },
  createdAt: '2026-11-30T00:00:00Z',
}
function result(age = 0): DiagnosisResult {
  const captured = new Date(Date.now() - age).toISOString()
  return {
    diagnosis: {
      summary: 'Observed failure',
      facts: [],
      hypotheses: [],
      missing_evidence: [],
      next_steps: [],
    },
    unsupportedFacts: 0,
    snapshot: {
      schema_version: '1',
      captured_at: captured,
      subjects: [],
      evidence: [
        {
          id: 'ev-1',
          kind: 'driver_status',
          subject: 'plc',
          captured_at: captured,
          values: { state: 'error' },
        },
        {
          id: 'ev-2',
          kind: 'tag_value',
          subject: 'plc/temp',
          captured_at: captured,
          values: { stale: true },
        },
      ],
      unavailable: [],
      truncated: false,
    },
  }
}
function panel(value: DiagnosisResult, follower: AiTaskFollower = async () => 'answer') {
  const runner = vi.fn(async () => value)
  const onOpenChange = vi.fn()
  const view = render(
    <MemoryRouter initialEntries={['/corec/i1/admin/drivers/plc']}>
      <AiTaskProvider runner={runner} followUp={follower}>
        <AiTaskPanel open onOpenChange={onOpenChange} request={request} title="Diagnosis" />
      </AiTaskProvider>
    </MemoryRouter>,
  )
  return { ...view, runner, onOpenChange }
}

beforeEach(async () => {
  await i18n.changeLanguage('en')
  localStorage.clear()
  useAiTaskStore.getState().reset()
  useConnectionStore.getState().setConnected(true)
  setActiveConnection({
    instanceId: 'i1',
    baseUrl: request.connectionId,
    secret: 'synthetic-secret',
  })
  saveProviders([{ name: 'local', baseUrl: 'http://127.0.0.1/v1', model: 'm' }])
  saveSelectedProvider('local')
})
afterEach(() => {
  cleanup()
  setActiveConnection(null)
  vi.restoreAllMocks()
})

describe('diagnosis result and task follow-up UI', () => {
  it('renders every captured evidence card when the model is unavailable', () => {
    render(
      <DiagnosisBody
        result={{ ...result(), diagnosis: null, failure: 'model_request_failed' }}
        answers={[]}
      />,
    )
    expect(screen.getByText(t('aiTask.invalidDiagnosis'))).toBeTruthy()
    expect(screen.getByText('driver_status · plc')).toBeTruthy()
    expect(screen.getByText('tag_value · plc/temp')).toBeTruthy()
  })

  it('can restart a driver task after declining external-host approval', async () => {
    const runner = vi.fn<AiTaskRunner>(async (_request, options) => {
      await options.beforeSend?.({ host: 'synthetic.test', external: true, requestBytes: 123 })
      return result()
    })
    render(
      <MemoryRouter initialEntries={['/corec/i1/admin/drivers/plc']}>
        <AiTaskProvider runner={runner} followUp={async () => 'answer'}>
          <DriverAiActions name="plc" />
        </AiTaskProvider>
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByRole('button', { name: t('aiTask.diagnoseDriver') }))
    await screen.findByText(t('aiTask.egressTitle'))
    fireEvent.click(screen.getAllByRole('button', { name: t('aiTask.egressCancel') })[0])
    await waitFor(() => expect(screen.queryByText(t('aiTask.egressTitle'))).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: t('aiTask.diagnoseDriver') }))
    await screen.findByText(t('aiTask.egressTitle'))
    fireEvent.click(screen.getByRole('button', { name: t('aiTask.egressAllow') }))
    await screen.findByText('Observed failure')
    expect(runner).toHaveBeenCalledTimes(2)
    expect(runner.mock.calls[0][0].taskId).not.toBe(runner.mock.calls[1][0].taskId)
  })

  it('reopens failed evidence without a new call and explicitly retries only the model', async () => {
    const first = { ...result(), diagnosis: null, failure: 'invalid_model_output' }
    const runner = vi
      .fn<AiTaskRunner>()
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(result())
    const view = (open: boolean) => (
      <MemoryRouter initialEntries={['/corec/i1/admin/drivers/plc']}>
        <AiTaskProvider runner={runner} followUp={async () => 'answer'}>
          {open && <AiTaskPanel open onOpenChange={() => {}} request={request} title="Diagnosis" />}
        </AiTaskProvider>
      </MemoryRouter>
    )
    const panel = render(view(true))
    await screen.findByText('driver_status · plc')
    panel.rerender(view(false))
    panel.rerender(view(true))
    await screen.findByText('driver_status · plc')
    expect(runner).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: t('aiTask.retryModel') }))
    await screen.findByText('Observed failure')
    expect(runner).toHaveBeenCalledTimes(2)
    expect(runner.mock.calls[1][1].snapshot).toBe(first.snapshot)
  })

  it('uses the reopened follow-up panel for one-time consent, and ignores IME confirmation', async () => {
    const runner = vi.fn<AiTaskRunner>(async () => result())
    const followUp = vi.fn<AiTaskFollower>(async (_record, _question, options) => {
      const grant = await options.beforeSend?.({
        host: 'model.example',
        requestBytes: 345,
        external: true,
      })
      return grant === 'once' ? 'sent once' : 'incorrect grant'
    })
    const view = (open: boolean) => (
      <MemoryRouter initialEntries={['/corec/i1/admin/drivers/plc']}>
        <AiTaskProvider runner={runner} followUp={followUp}>
          {open && <AiTaskPanel open onOpenChange={() => {}} request={request} title="Diagnosis" />}
        </AiTaskProvider>
      </MemoryRouter>
    )
    const panel = render(view(true))
    await screen.findByText('Observed failure')
    panel.rerender(view(false))
    panel.rerender(view(true))
    const input = await screen.findByLabelText(t('aiTask.followUpPlaceholder'))
    fireEvent.change(input, { target: { value: 'check sensor' } })
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })
    expect(followUp).not.toHaveBeenCalled()
    fireEvent.keyDown(input, { key: 'Enter' })
    await screen.findByText(t('aiTask.egressTitle'))
    fireEvent.click(screen.getByRole('button', { name: t('aiTask.egressCancel') }))
    await waitFor(() => expect(input).not.toBeDisabled())
    expect(input).toHaveValue('check sensor')
    expect(useAiTaskStore.getState().tasks.task.followUps).toBe(0)
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.click(await screen.findByRole('button', { name: t('aiTask.egressOnce') }))
    await screen.findByText('sent once')
    expect(runner).toHaveBeenCalledTimes(1)
    expect(isHostAllowed('model.example')).toBe(false)
    expect(useAiTaskStore.getState().tasks.task.followUps).toBe(1)
  })

  it('requires an old-data choice and can refresh and rerun the diagnosis', async () => {
    const followUp = vi.fn(async () => 'old snapshot answer')
    const view = panel(result(SNAPSHOT_MAX_AGE_MS + 100), followUp)
    await screen.findByLabelText(t('aiTask.followUpPlaceholder'))
    expect(screen.getByText(t('aiTask.followUpExpired'))).toBeTruthy()
    fireEvent.change(screen.getByLabelText(t('aiTask.followUpPlaceholder')), {
      target: { value: 'why?' },
    })
    fireEvent.click(screen.getByRole('button', { name: t('aiTask.followUpSend') }))
    await waitFor(() =>
      expect(
        (
          screen.getByRole('button', {
            name: t('aiTask.continueWithOldSnapshot'),
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false),
    )
    expect(followUp).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: t('aiTask.continueWithOldSnapshot') }))
    await screen.findByText('old snapshot answer')
    expect(followUp).toHaveBeenCalledTimes(1)
    fireEvent.change(screen.getByLabelText(t('aiTask.followUpPlaceholder')), {
      target: { value: 'again?' },
    })
    fireEvent.click(screen.getByRole('button', { name: t('aiTask.followUpSend') }))
    await screen.findByText(t('aiTask.followUpExpired'))
    fireEvent.click(screen.getByRole('button', { name: t('aiTask.refreshDiagnosis') }))
    await waitFor(() => expect(view.runner).toHaveBeenCalledTimes(2))
    expect(useAiTaskStore.getState().tasks.task.followUps).toBe(0)
  })

  it('replaces the composer after three follow-ups', async () => {
    const followUp = vi.fn(async () => 'answer')
    panel(result(), followUp)
    for (let index = 0; index < MAX_FOLLOW_UPS; index++) {
      const input = await screen.findByLabelText(t('aiTask.followUpPlaceholder'))
      fireEvent.change(input, { target: { value: `question ${index}` } })
      fireEvent.click(screen.getByRole('button', { name: t('aiTask.followUpSend') }))
      await waitFor(() => expect(followUp).toHaveBeenCalledTimes(index + 1))
    }
    expect(screen.queryByLabelText(t('aiTask.followUpPlaceholder'))).toBeNull()
    expect(screen.getByRole('button', { name: t('aiTask.refreshDiagnosis') })).toBeTruthy()
  })

  it('aborts a pending follow-up when its panel unmounts', async () => {
    let signal: AbortSignal | undefined
    const followUp: AiTaskFollower = async (_task, _question, options) => {
      signal = options.signal
      return new Promise((_resolve, reject) =>
        options.signal.addEventListener(
          'abort',
          () => reject(new DOMException('cancelled', 'AbortError')),
          { once: true },
        ),
      )
    }
    const view = panel(result(), followUp)
    fireEvent.change(await screen.findByLabelText(t('aiTask.followUpPlaceholder')), {
      target: { value: 'why?' },
    })
    fireEvent.click(screen.getByRole('button', { name: t('aiTask.followUpSend') }))
    await act(async () => {
      view.unmount()
    })
    expect(signal?.aborted).toBe(true)
  })

  it('distinguishes no change from missing information, and stages only explicit, safe selections', () => {
    const base = {
      config_digest: 'sha256:abc',
      target: { kind: 'driver' as const, name: 'plc' },
      risks: [],
      unknowns: [],
      changes: [],
    }
    const projection = {
      config_digest: base.config_digest,
      scope: 'drivers',
      redacted: [],
      schema_version: '1',
      captured_at: 't',
    }
    const onStage = vi.fn()
    const props = { onStage, stageMessage: null }
    const view = render(
      <ProposalBody {...props} result={{ proposal: base, projection, impacted: [] }} />,
    )
    expect(screen.getByText(t('aiTask.proposalNoChange'))).toBeTruthy()
    expect(screen.queryByRole('button', { name: t('aiTask.proposalStage') })).toBeNull()
    const unknowns = [{ path: 'drivers.plc', question: 'Which sensor?' }]
    view.rerender(
      <ProposalBody
        {...props}
        result={{ proposal: { ...base, unknowns }, projection, impacted: [] }}
      />,
    )
    expect(screen.getByText(t('aiTask.proposalInsufficient'))).toBeTruthy()
    const safe = {
      path: 'drivers.plc.settings.timeout',
      reason: 'check',
      before: 10,
      after: 11,
      confidence: 'low' as const,
    }
    const changes = [
      safe,
      { ...safe, path: 'drivers.plc.settings.token', after: 'never-display' },
      { ...safe, path: 'drivers.plc.settings', after: {} },
    ]
    view.rerender(
      <ProposalBody
        {...props}
        result={{ proposal: { ...base, changes }, projection, impacted: [] }}
      />,
    )
    const [valid, secret, object] = screen.getAllByRole('checkbox')
    expect(valid).not.toBeChecked()
    expect(secret).toBeDisabled()
    expect(object).toBeDisabled()
    expect(screen.queryByText(/never-display/)).toBeNull()
    const stage = screen.getByRole('button', { name: t('aiTask.proposalStage') })
    expect(stage).toBeDisabled()
    fireEvent.click(valid)
    fireEvent.click(stage)
    expect(onStage).toHaveBeenCalledWith([safe])
  })

  it('visibly highlights deterministic rule expectation mismatches', () => {
    render(
      <RuleCasesBody
        result={{
          match: 'value > 10',
          cases: [
            {
              name: 'boundary',
              point: {
                driver: 'plc',
                tag: 'temp',
                value: 10,
                type: 'int16',
                quality: 0,
                timestamp: 't',
              },
              expected: true,
            },
          ],
          results: [{ index: 0, matched: false, expected: true, ok: false }],
          errors: 0,
        }}
      />,
    )
    const mismatch = screen.getByText(t('aiTask.ruleMismatch'))
    expect(mismatch.closest('tr')?.className).toContain('bg-destructive/10')
  })
})
