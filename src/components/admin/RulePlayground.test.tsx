// @vitest-environment jsdom
// Component-level test for the RuleWizard's Playground (RulePlayground).
// The endpoint layer is mocked (real hook wiring: useRulesPreview →
// postRulesPreview); i18n is forced to English for deterministic content
// assertions.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ReactElement } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { RulePlayground } from '@/components/admin/RulePlayground'
import i18n from '@/i18n'
import { CONFIG_TEMPLATES } from '@/lib/configTemplates'
import { parseConfigYaml } from '@/lib/configYaml'
import type { RulesPreviewResult } from '@/types/api'

vi.mock('@/api/endpoints', () => ({
  postRulesPreview: vi.fn(),
}))

import * as api from '@/api/endpoints'

const DEFAULTS = {
  driver: 'plc1',
  tag: 'temperature',
  value: '96.5',
  type: 'float64' as const,
  quality: 0,
}

const evaluated = (matched: boolean): RulesPreviewResult => ({
  outcome: 'evaluated',
  matched,
})

const compileError: RulesPreviewResult = {
  outcome: 'error',
  status: 400,
  error:
    'failed to create rule preview: invalid match expression "tag ==": unexpected token EOF (1:6)',
}

function renderWithClient(el: ReactElement) {
  const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
  const utils = render(<QueryClientProvider client={qc}>{el}</QueryClientProvider>)
  return {
    ...utils,
    rerenderEl: (next: ReactElement) =>
      utils.rerender(<QueryClientProvider client={qc}>{next}</QueryClientProvider>),
  }
}

/** The point the component is expected to build from the default form. */
function expectedPoint() {
  return {
    driver: 'plc1',
    device: '',
    group: '',
    tag: 'temperature',
    value: 96.5,
    type: 'float64',
    quality: 0,
    timestamp: expect.any(String),
  }
}

async function openPlayground() {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /Playground/ }))
  })
}

beforeAll(async () => {
  await i18n.changeLanguage('en')
})

beforeEach(() => {
  vi.clearAllMocks()
})

// vitest runs without globals:true — @testing-library/react's auto-cleanup
// never registers; clean the DOM explicitly between tests.
afterEach(() => {
  cleanup()
})

// Suite timeout raised from the 5s default: each test renders two Radix
// Selects, which is expensive under jsdom (first test pays the environment
// warm-up), and full-suite runs on a loaded runner can exceed the default.
describe('RulePlayground', { timeout: 15_000 }, () => {
  it('renders collapsed and expands the sample point form with defaults', async () => {
    renderWithClient(<RulePlayground match="value > 90" defaults={DEFAULTS} />)

    // Collapsed: the mini form is hidden.
    expect(screen.queryByDisplayValue('96.5')).toBeNull()

    await openPlayground()

    expect(screen.getByDisplayValue('plc1')).toBeTruthy()
    expect(screen.getByDisplayValue('temperature')).toBeTruthy()
    expect(screen.getByDisplayValue('96.5')).toBeTruthy()
    expect(screen.getByText('float64')).toBeTruthy()
    expect(screen.getByText('Good')).toBeTruthy()
  })

  it('shows ordered sample routing and hides stale output, without publishing', async () => {
    const config = parseConfigYaml(CONFIG_TEMPLATES.find((t) => t.id === 's7-mqtt-transform')!.yaml)
    const defaults = { ...DEFAULTS, driver: 'plc-s7', tag: 'temp_celsius', value: '20' }
    vi.mocked(api.postRulesPreview)
      .mockResolvedValueOnce(evaluated(true))
      .mockResolvedValueOnce(evaluated(true))
    renderWithClient(<RulePlayground defaults={defaults} flow={{ config, disabled: [] }} />)
    fireEvent.click(screen.getByRole('button', { name: /Preview routing/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Trace sample' }))
    expect(await screen.findByText('Expected transports: cloud-mqtt')).toBeTruthy()
    const steps = screen.getAllByRole('listitem')
    expect(steps[0]).toHaveTextContent(
      /#50 convert-temp-fahrenheit.*Matched.*Transformed.*temp_fahrenheit = 68.*Continue/,
    )
    expect(steps[1]).toHaveTextContent(
      /#100 forward-all.*Matched.*temp_fahrenheit = 68.*Stop.*cloud-mqtt/,
    )
    fireEvent.change(screen.getByDisplayValue('20'), { target: { value: '22' } })
    expect(screen.queryByText('Expected transports: cloud-mqtt')).toBeNull()
    expect(api.postRulesPreview).toHaveBeenCalledTimes(2)
  })

  it('distinguishes no route from preview failure and honors a disabled forwarding rule', async () => {
    const config = parseConfigYaml(CONFIG_TEMPLATES.find((t) => t.id === 's7-mqtt-transform')!.yaml)
    vi.mocked(api.postRulesPreview)
      .mockResolvedValueOnce(evaluated(true))
      .mockResolvedValueOnce(compileError)
    renderWithClient(
      <RulePlayground defaults={DEFAULTS} flow={{ config, disabled: ['forward-all'] }} />,
    )
    fireEvent.click(screen.getByRole('button', { name: /Preview routing/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Trace sample' }))
    expect(await screen.findByText('No transport receives this sample.')).toBeTruthy()
    expect(screen.getAllByRole('listitem')[1]).toHaveTextContent('Disabled')
    fireEvent.click(screen.getByRole('button', { name: 'Trace sample' }))
    expect(await screen.findByText(/Trace incomplete/)).toBeTruthy()
    expect(screen.queryByText('No transport receives this sample.')).toBeNull()
    expect(api.postRulesPreview).toHaveBeenCalledTimes(2)
  })

  it('previews the current match against the built sample point and shows a hit', async () => {
    vi.mocked(api.postRulesPreview).mockResolvedValue(evaluated(true))
    renderWithClient(<RulePlayground match="value > 90" defaults={DEFAULTS} />)
    await openPlayground()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Preview' }))
    })

    expect(api.postRulesPreview).toHaveBeenCalledWith('value > 90', expectedPoint())
    expect(await screen.findByText('Matched')).toBeTruthy()
  })

  it('shows a miss as a plain result (not an error)', async () => {
    vi.mocked(api.postRulesPreview).mockResolvedValue(evaluated(false))
    renderWithClient(<RulePlayground match="value > 900" defaults={DEFAULTS} />)
    await openPlayground()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Preview' }))
    })

    expect(await screen.findByText('Not matched')).toBeTruthy()
  })

  it('shows compile errors verbatim next to the editor (400)', async () => {
    vi.mocked(api.postRulesPreview).mockResolvedValue(compileError)
    renderWithClient(<RulePlayground match="tag ==" defaults={DEFAULTS} />)
    await openPlayground()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Preview' }))
    })

    expect(await screen.findByText('Preview failed')).toBeTruthy()
    expect(screen.getByText(/failed to create rule preview: invalid match expression/)).toBeTruthy()
  })

  it('shows the unsupported-engine message for a 501', async () => {
    vi.mocked(api.postRulesPreview).mockResolvedValue({
      outcome: 'error',
      status: 501,
      error: 'rule preview not supported by this engine',
    })
    renderWithClient(<RulePlayground match="ALL" defaults={DEFAULTS} />)
    await openPlayground()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Preview' }))
    })

    expect(await screen.findByText('Rule preview is not supported by this engine')).toBeTruthy()
    expect(screen.getByText('rule preview not supported by this engine')).toBeTruthy()
  })

  it('disables the run button when the match expression is empty', async () => {
    renderWithClient(<RulePlayground match="   " defaults={DEFAULTS} />)
    await openPlayground()

    const runBtn = screen.getByRole('button', { name: 'Preview' })
    expect(runBtn).toBeDisabled()
    expect(screen.getByText('Enter a match expression to run a preview.')).toBeTruthy()
    expect(api.postRulesPreview).not.toHaveBeenCalled()
  })

  it('disables the run button while a preview is in flight', async () => {
    let resolvePreview: (v: RulesPreviewResult) => void = () => {}
    vi.mocked(api.postRulesPreview).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePreview = resolve
        }),
    )
    renderWithClient(<RulePlayground match="value > 90" defaults={DEFAULTS} />)
    await openPlayground()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Preview' }))
    })

    const pendingBtn = screen.getByRole('button', { name: 'Preview' })
    expect(pendingBtn).toBeDisabled()
    fireEvent.click(pendingBtn)
    expect(api.postRulesPreview).toHaveBeenCalledTimes(1)

    await act(async () => {
      resolvePreview(evaluated(true))
    })
    expect(await screen.findByText('Matched')).toBeTruthy()
  })

  it('sends a non-numeric sample value as a string', async () => {
    vi.mocked(api.postRulesPreview).mockResolvedValue(evaluated(true))
    renderWithClient(<RulePlayground match="tag contains 'temp'" defaults={DEFAULTS} />)
    await openPlayground()

    fireEvent.change(screen.getByDisplayValue('96.5'), { target: { value: 'hot' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Preview' }))
    })

    const call = vi.mocked(api.postRulesPreview).mock.calls[0]
    expect(call[0]).toBe("tag contains 'temp'")
    expect(call[1]?.value).toBe('hot')
  })

  // The DSL supports device/group — an expression like
  // `device == "meter-01"` must be trial-runnable.
  it('sends the typed device/group with the sample point', async () => {
    vi.mocked(api.postRulesPreview).mockResolvedValue(evaluated(true))
    renderWithClient(<RulePlayground match='device == "meter-01"' defaults={DEFAULTS} />)
    await openPlayground()

    // The mini form's textboxes render in a fixed order:
    // driver, device, group, tag, value (labels lack htmlFor, so select
    // positionally).
    const boxes = () => screen.getAllByRole('textbox')
    expect((boxes()[0] as HTMLInputElement).value).toBe('plc1')
    expect((boxes()[1] as HTMLInputElement).value).toBe('')

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Preview' }))
    })
    // Defaults: device/group are sent empty.
    let call = vi.mocked(api.postRulesPreview).mock.calls[0]
    expect(call[1]?.device).toBe('')
    expect(call[1]?.group).toBe('')

    fireEvent.change(boxes()[1]!, { target: { value: 'meter-01' } })
    fireEvent.change(boxes()[2]!, { target: { value: 'zone-1' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Preview' }))
    })
    call = vi.mocked(api.postRulesPreview).mock.calls[1]
    expect(call[1]?.device).toBe('meter-01')
    expect(call[1]?.group).toBe('zone-1')
  })

  it('shows a transport failure without throwing', async () => {
    vi.mocked(api.postRulesPreview).mockRejectedValue(new Error('network unreachable'))
    renderWithClient(<RulePlayground match="value > 90" defaults={DEFAULTS} />)
    await openPlayground()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Preview' }))
    })

    expect(await screen.findByText('Preview failed')).toBeTruthy()
    expect(screen.getByText('network unreachable')).toBeTruthy()
  })

  it('hides the previous verdict once the match expression changes (stale guard)', async () => {
    vi.mocked(api.postRulesPreview).mockResolvedValue(evaluated(true))
    const { rerenderEl } = renderWithClient(
      <RulePlayground match="value > 90" defaults={DEFAULTS} />,
    )
    await openPlayground()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Preview' }))
    })
    expect(await screen.findByText('Matched')).toBeTruthy()

    // The verdict described the previous expression — editing it must hide it.
    rerenderEl(<RulePlayground match="value > 99" defaults={DEFAULTS} />)
    expect(screen.queryByText('Matched')).toBeNull()
  })
})
