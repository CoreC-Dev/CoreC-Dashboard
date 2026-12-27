// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setActiveConnection } from '@/api/activeConnection'
import { getConfigProjection } from '@/api/endpoints'
import { ConfigReview } from '@/components/ai/ConfigReview'
import { ConfigReviewDraft } from '@/components/ai/ConfigReviewDraft'
import i18n from '@/i18n'
import { useAiTaskStore } from '@/stores/aiTaskStore'
import { useConfigDraftStore } from '@/stores/configDraftStore'
import { useConfigStore } from '@/stores/configStore'
import type { AiTaskRequest } from '@/types/aiTask'
import type { ConfigProposalResult } from '@/types/configProposal'

vi.mock('@/stores/themeStore', () => ({ useThemeStore: vi.fn() }))
vi.mock('@/api/endpoints', () => ({ getConfigProjection: vi.fn() }))
const t = (key: string, options = {}) => i18n.t(`configReview.${key}`, options)
const target = { kind: 'driver', name: 'plc1' } as const
const request: AiTaskRequest = {
  target,
  taskId: 'review',
  kind: 'config-proposal',
  instanceId: 'site',
  connectionId: 'http://test',
  createdAt: 't',
}
const projection = {
  schema_version: '1',
  scope: 'drivers',
  captured_at: 't',
  config_digest: 'v1',
  redacted: [],
  drivers: [{ name: 'plc1', type: 'modbus', settings: { timeout: '5s' } }],
}
const change = {
  path: 'drivers[0].settings.timeout',
  before: '5s',
  after: '6s',
  reason: 'Check throughput',
  confidence: 'high' as const,
}
const result: ConfigProposalResult = {
  proposal: { target, config_digest: 'v1', changes: [change], unknowns: [], risks: [] },
  projection,
  impacted: [],
}
const connection = { instanceId: 'site', baseUrl: 'http://test', secret: '' }
const get = useConfigStore.getState
const tasks = useAiTaskStore.getState
const run = vi.fn()
const preview = vi.fn()
const stage = () =>
  screen.getByRole('button', { name: t('stage', { count: 1 }) }) as HTMLButtonElement

function Center() {
  const form = useConfigStore()
  return (
    <ConfigReviewDraft
      beforeYaml={form.getSavedYaml()}
      afterYaml={form.getWorkingYaml()!}
      open={preview}
      editorDirty={true}
    />
  )
}
function mount(value: ConfigProposalResult | null = result) {
  if (value) {
    tasks().create({
      ...request,
      instruction: JSON.stringify({ goal: 'Reduce timeouts', constraints: 'Keep rate' }),
    })
    tasks().finish(request.taskId, value)
  }
  return render(
    <MemoryRouter>
      <Routes>
        <Route
          path="/"
          element={<ConfigReview request={request} result={value} busy={false} run={run} />}
        />
        <Route path="/corec/site/admin/config" element={<Center />} />
      </Routes>
    </MemoryRouter>,
  )
}
function selectAndStage() {
  const checkbox = screen.getByRole('checkbox') as HTMLInputElement
  expect(checkbox.checked).toBe(false)
  fireEvent.click(checkbox)
  fireEvent.click(stage())
}

beforeEach(async () => {
  await i18n.changeLanguage('en')
  vi.clearAllMocks()
  vi.mocked(getConfigProjection).mockResolvedValue(projection)
  setActiveConnection(connection)
  tasks().reset()
  get().reset()
  get().seedFromServer(
    'global:\n  log-level: info\ndrivers:\n  - name: plc1\n    type: modbus\n    settings:\n      timeout: 5s\n    tags: []\n',
    '"v1"',
  )
  get().updateGlobalField('log-level', 'debug')
})
afterEach(() => {
  cleanup()
  setActiveConnection(null)
  tasks().reset()
  get().reset()
})

describe('operator review', () => {
  it('opens without a call, requires a goal, and sends constraints only on submit', () => {
    mount(null)
    expect(run).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText(t('goal')), { target: { value: '   ' } })
    fireEvent.click(screen.getByText(t('generate')))
    expect(run).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText(t('goal')), { target: { value: 'Reduce bus load' } })
    fireEvent.change(screen.getByLabelText(t('constraints')), {
      target: { value: 'Leave alarm rate' },
    })
    fireEvent.click(screen.getByText(t('generate')))
    expect(JSON.parse(run.mock.calls[0][0].instruction)).toEqual({
      goal: 'Reduce bus load',
      constraints: 'Leave alarm rate',
    })
  })

  it('offers only fresh status from the same driver, requires opt-in and never copies the explanation', () => {
    const now = new Date().toISOString()
    const status = (id: string, at: string, instanceId: string) => {
      tasks().create({ ...request, taskId: id, kind: 'diagnose', instanceId })
      tasks().finish(id, {
        diagnosis: { summary: 'not evidence' },
        snapshot: {
          schema_version: '1',
          captured_at: at,
          subjects: [],
          truncated: false,
          unavailable: [],
          evidence: [
            {
              id,
              kind: 'driver_status',
              subject: 'plc1',
              captured_at: at,
              values: { paused: true, state: 'connected' },
            },
          ],
        },
      })
    }
    status('wrong', now, 'other')
    status('expired', new Date(Date.now() - 600000).toISOString(), 'site')
    status('future', new Date(Date.now() + 600000).toISOString(), 'site')
    status('right', now, 'site')
    mount(null)
    const checkbox = screen.getByRole('checkbox') as HTMLInputElement
    expect(checkbox.checked).toBe(false)
    expect(screen.queryByText(/not evidence/)).toBeNull()
    fireEvent.click(checkbox)
    fireEvent.change(screen.getByLabelText(t('goal')), { target: { value: 'Reduce load' } })
    fireEvent.click(screen.getByText(t('generate')))
    expect(JSON.parse(run.mock.calls[0][0].instruction).diagnosis).toEqual({
      taskId: 'right',
      capturedAt: now,
    })
  })

  it('stages locally, keeps YAML separate and links to the full diff with existing and new edits', async () => {
    useConfigDraftStore.setState({ yaml: '# independent' })
    mount()
    expect(
      (screen.getByRole('button', { name: t('stage', { count: 0 }) }) as HTMLButtonElement)
        .disabled,
    ).toBe(true)
    selectAndStage()
    const link = await screen.findByRole('link', { name: t('open') })
    expect(getConfigProjection).toHaveBeenCalledTimes(1)
    expect(getConfigProjection).toHaveBeenCalledWith({ scope: 'drivers', name: 'plc1' })
    expect(get().findDriver('plc1')?.settings.timeout).toBe('6s')
    expect(get().savedConfig?.drivers?.[0].settings.timeout).toBe('5s')
    expect(useConfigDraftStore.getState().yaml).toBe('# independent')
    fireEvent.click(link)
    expect(screen.getByText(/global.log-level/)).toBeTruthy()
    expect(screen.getByText(/drivers.0.settings.timeout/)).toBeTruthy()
    expect(screen.getByText(/log-level: debug/)).toBeTruthy()
    expect(screen.getByText(/timeout: 6s/)).toBeTruthy()
    expect(preview).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText(t('preview')))
    expect(preview).toHaveBeenCalledTimes(1)
  })

  it('can undo just the staged changes without discarding other edits', async () => {
    const before = get().workingConfig
    mount()
    selectAndStage()
    fireEvent.click(await screen.findByText(t('undo')))
    expect(get().workingConfig).toBe(before)
    expect(get().dirty).toBe(true)
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('never offers unbound or sensitive values for adoption', () => {
    mount({
      ...result,
      proposal: {
        ...result.proposal,
        changes: [
          { ...change, path: 'drivers.plc1.settings.hidden' },
          { ...change, path: 'drivers.plc1.settings.password', after: 'NEVER_SHOW' },
        ],
      },
    })
    for (const input of screen.getAllByRole('checkbox'))
      expect((input as HTMLInputElement).disabled).toBe(true)
    expect(screen.queryByText(/NEVER_SHOW/)).toBeNull()
    expect(getConfigProjection).not.toHaveBeenCalled()
  })

  it.each(['stale', 'checkFailed'] as const)(
    'keeps the current goal available for regeneration on %s',
    async (key) => {
      if (key === 'stale')
        vi.mocked(getConfigProjection).mockResolvedValue({ ...projection, config_digest: 'v2' })
      else vi.mocked(getConfigProjection).mockRejectedValue(new Error('private backend error'))
      const before = get().workingConfig
      mount()
      selectAndStage()
      expect((await screen.findByRole('alert')).textContent).toBe(t(key))
      expect(get().workingConfig).toBe(before)
      expect(screen.queryByRole('link')).toBeNull()
      fireEvent.click(screen.getByText(t('regenerate')))
      expect(JSON.parse(run.mock.calls[0][0].instruction)).toEqual({
        goal: 'Reduce timeouts',
        constraints: 'Keep rate',
      })
    },
  )

  it.each(['switch', 'edit', 'replace', 'close'])('rejects a recheck after %s', async (action) => {
    let resolve!: (p: typeof projection) => void
    vi.mocked(getConfigProjection).mockReturnValue(
      new Promise((r) => {
        resolve = r
      }),
    )
    const view = mount()
    selectAndStage()
    await waitFor(() => expect(getConfigProjection).toHaveBeenCalledTimes(1))
    await act(async () => {
      if (action === 'switch') setActiveConnection(connection)
      if (action === 'edit') get().updateGlobalField('log-level', 'error')
      if (action === 'replace') tasks().create(request)
      if (action === 'close') view.unmount()
      resolve(projection)
    })
    expect(get().findDriver('plc1')?.settings.timeout).toBe('5s')
    expect(screen.queryByRole('link')).toBeNull()
  })
})
