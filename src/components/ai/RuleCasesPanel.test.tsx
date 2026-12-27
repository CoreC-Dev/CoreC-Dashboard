// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getConnectionGeneration, setActiveConnection } from '@/api/activeConnection'
import { previewRulesBatch } from '@/api/endpoints'
import { RuleCasesBody } from '@/components/ai/RuleCasesBody'
import { RuleCasesPanel } from '@/components/ai/RuleCasesPanel'
import i18n from '@/i18n'
import type { AiTaskRequest } from '@/types/aiTask'
import type { RuleCasesOutcome } from '@/types/ruleCases'

vi.mock('@/api/endpoints', () => ({ previewRulesBatch: vi.fn() }))
const model = vi.hoisted(() => vi.fn<(request: AiTaskRequest) => void>())
vi.mock('@/components/ai/AiTaskPanel', () => ({
  AiTaskPanel: ({ request }: { request: AiTaskRequest }) => {
    model(request)
    return null
  },
}))

const site = { instanceId: 'local', baseUrl: 'http://127.0.0.1:9090', secret: 'fake-key' }
const source = `  value > 10${' '.repeat(2000)}&& value < 20  \n`
const t = (key: string, args: Record<string, string | number> = {}) =>
  i18n.t(`aiRules.${key}`, args)
const button = (key: string) => screen.getByRole('button', { name: t(key) })
const click = (key: string) => fireEvent.click(button(key))
const change = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } })
const preview = vi.mocked(previewRulesBatch)
const props = {
  open: true,
  onOpenChange: vi.fn(),
  taskId: 'rules',
  name: 'temperature',
  match: source,
}
const point = {
  driver: 'driver-A',
  device: 'station B',
  group: 'line Z',
  tag: 'temperature',
  type: 'uint8' as const,
  value: 30,
  quality: 2,
  timestamp: '2024-01-01T00:00:00.000123456Z',
  metadata: { location: 'test' },
  is_stale: true,
}

beforeEach(async () => {
  await i18n.changeLanguage('en')
  localStorage.clear()
  setActiveConnection(site)
  preview.mockImplementation(async (_match, cases) => ({
    results: cases.map(({ expected }, index) => ({
      index,
      expected,
      matched: false,
      ok: expected !== true,
    })),
    errors: 0,
  }))
})
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
  setActiveConnection(null)
  localStorage.clear()
})

describe('rule sample panel', () => {
  it('starts without egress, runs exact source and keeps AI generation opt-in and untruncated', async () => {
    render(<RuleCasesPanel {...props} />)
    expect(model).not.toHaveBeenCalled()
    expect(preview).not.toHaveBeenCalled()
    expect(screen.getByRole('textbox', { name: t('expression') })).toHaveValue(source)
    click('run')
    await waitFor(() => expect(button('run')).toBeEnabled())
    expect(preview).toHaveBeenCalledTimes(1)
    const [match, cases] = preview.mock.calls[0]
    expect(match).toBe(source)
    expect(cases.map(({ point }) => point.value)).toEqual([9, 10, 11, 19, 20, 21, 10, 10])
    expect(cases.every((item) => !Object.hasOwn(item, 'expected'))).toBe(true)
    expect(model).not.toHaveBeenCalled()
    click('ai')
    expect(model).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: 'rules',
        ruleExpression: source,
        target: { kind: 'rule', name: props.name },
      }),
    )
    expect(model.mock.calls[0][0]).not.toHaveProperty('instruction')
  })

  it('keeps oversized input intact with a linked error and blocks both send paths', () => {
    const match = '中'.repeat(5462)
    render(<RuleCasesPanel {...props} match={match} />)
    const input = screen.getByRole('textbox', { name: t('expression') })
    expect(input).toHaveValue(match)
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input).toHaveAccessibleDescription(expect.stringContaining(t('invalidExpression')))
    expect(button('run')).toBeDisabled()
    expect(button('ai')).toBeDisabled()
    expect(preview).not.toHaveBeenCalled()
    expect(model).not.toHaveBeenCalled()
  })

  it('rejects narrowing and lossy integer syntax in the editor, saves an explicit false, reloads on an edited rule and reruns without AI', async () => {
    const view = render(<RuleCasesPanel {...props} />)
    fireEvent.click(screen.getAllByRole('button', { name: t('edit', { index: 1 }) })[0])
    const form = within(screen.getByRole('form'))
    change(form.getByLabelText(i18n.t('common.type')), 'uint8')
    const input = form.getByLabelText(i18n.t('common.value'))
    const apply = form.getByRole('button', { name: t('apply') })
    for (const invalid of ['256', '1.0', '1e0', '"11"', '-0']) {
      change(input, invalid)
      fireEvent.click(apply)
      expect(input).toHaveAttribute('aria-invalid', 'true')
      expect(input).toHaveFocus()
    }
    expect(preview).not.toHaveBeenCalled()
    change(input, '255')
    change(form.getByLabelText(i18n.t('common.device')), 'test-device')
    fireEvent.click(apply)
    change(screen.getAllByRole('combobox')[0], 'false')
    click('save')
    expect(screen.getByText(t('saved'))).toBeVisible()
    expect(localStorage.length).toBe(1)
    const stored = localStorage.getItem(localStorage.key(0) ?? '')
    expect(stored).not.toContain(site.secret)
    expect(stored).not.toContain('value > 10')
    const edited = ' value > 40 '
    view.rerender(<RuleCasesPanel {...props} taskId="next" match={edited} />)
    click('load')
    expect(screen.getByRole('textbox', { name: t('expression') })).toHaveValue(edited)
    expect(screen.getAllByRole('combobox')[0]).toHaveValue('false')
    click('run')
    await waitFor(() => expect(button('run')).toBeEnabled())
    expect(preview.mock.calls[0][0]).toBe(edited)
    const cases = preview.mock.calls[0][1]
    expect(cases[0]).toMatchObject({
      expected: false,
      point: { value: 255, device: 'test-device', type: 'uint8' },
    })
    expect(screen.getByText(t('ok'))).toBeVisible()
    change(screen.getByRole('textbox', { name: t('expression') }), 'value == 100')
    expect(screen.queryByText(t('ok'))).not.toBeInTheDocument()
    click('run')
    await waitFor(() => expect(button('run')).toBeEnabled())
    expect(preview).toHaveBeenLastCalledWith('value == 100', cases)
    expect(model).not.toHaveBeenCalled()
    view.rerender(<RuleCasesPanel {...props} taskId="other-rule" name="pressure" />)
    expect(screen.queryByRole('button', { name: t('load') })).not.toBeInTheDocument()
    setActiveConnection({ ...site, instanceId: 'second-site' })
    view.rerender(<RuleCasesPanel {...props} taskId="other-site" />)
    expect(screen.queryByRole('button', { name: t('load') })).not.toBeInTheDocument()
  })

  it('protects changes, permits undo, confirms overwrites/deletions and fails closed on corrupted storage', async () => {
    render(<RuleCasesPanel {...props} />)
    click('save')
    change(screen.getAllByRole('combobox')[0], 'true')
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: i18n.t('common.close') }))
    expect(props.onOpenChange).not.toHaveBeenCalled()
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: i18n.t('common.cancel'),
      }),
    )
    click('save')
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: i18n.t('common.cancel'),
      }),
    )
    expect(screen.getAllByRole('combobox')[0]).toHaveValue('true')
    click('undo')
    expect(screen.getAllByRole('combobox')[0]).toHaveValue('')
    localStorage.setItem(localStorage.key(0) ?? '', '{"cases":[]}')
    click('load')
    expect(screen.getByRole('alert')).toHaveTextContent(t('storageError'))
    click('forget')
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: i18n.t('common.delete'),
      }),
    )
    await waitFor(() => expect(localStorage.length).toBe(0))
    expect(preview).not.toHaveBeenCalled()
  })

  it('does not display late results or send further requests after reconnect', async () => {
    render(<RuleCasesPanel {...props} />)
    click('run')
    setActiveConnection(site)
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(t('stale')))
    expect(screen.queryByText(t('ok'))).not.toBeInTheDocument()
    expect(button('ai')).toBeDisabled()
    expect(button('run')).toBeDisabled()
    expect(button('save')).toBeDisabled()
    expect(preview).toHaveBeenCalledTimes(1)
    expect(model).not.toHaveBeenCalled()
  })
})

describe('engine and expectation separation', () => {
  const result: RuleCasesOutcome = {
    match: source,
    cases: [
      { point, expected: true },
      { point, expected: false },
      { point },
      { point, expected: false },
    ],
    results: [
      { index: 0, expected: true, matched: false, ok: false, error: 'bad operand' },
      { index: 1, expected: false, matched: true, ok: false },
      { index: 2, matched: false, ok: true },
      { index: 3, expected: false, matched: false, ok: true },
    ],
    errors: 1,
  }
  it('shows every field and distinguishes evaluation failure, mismatch, unset and pass', () => {
    render(<RuleCasesBody result={result} />)
    const [, error, mismatch, unset, pass] = screen.getAllByRole('row')
    expect(error).toHaveTextContent('bad operand')
    expect(error).not.toHaveTextContent(i18n.t('aiTask.ruleMismatch'))
    expect(mismatch).toHaveTextContent(i18n.t('aiTask.ruleMismatch'))
    expect(mismatch.className).toContain('bg-destructive/10')
    expect(unset).toHaveTextContent(t('unset'))
    expect(pass).toHaveTextContent(t('ok'))
    for (const text of [
      'driver-A',
      'station B',
      'line Z',
      'temperature',
      'uint8',
      '30',
      '2 · Uncertain',
      point.timestamp,
      'location',
      'true',
    ]) {
      expect(pass).toHaveTextContent(text)
    }
  })

  it('shows compilation failure once, never interpreting placeholder verdicts', () => {
    render(<RuleCasesBody result={{ ...result, compileError: 'invalid expression', errors: 4 }} />)
    expect(screen.getByRole('alert')).toHaveTextContent('invalid expression')
    expect(screen.queryByText(i18n.t('aiTask.ruleMismatch'))).not.toBeInTheDocument()
    expect(screen.queryByText(/bad operand/)).not.toBeInTheDocument()
    expect(screen.queryByText(t('ok'))).not.toBeInTheDocument()
  })

  it('shows the model prediction separately, preserves only operator expectations, and invalidates stale predictions', async () => {
    const scope = {
      instanceId: site.instanceId,
      connectionId: site.baseUrl,
      generation: getConnectionGeneration(),
      rule: 'temp',
    }
    render(
      <RuleCasesBody
        result={{
          match: source,
          scope,
          cases: [{ point, reason: 'AI annotation' }],
          predictions: [false],
          results: [{ index: 0, matched: true, ok: true }],
          errors: 0,
        }}
      />,
    )
    expect(screen.getByText(t('predictions'))).toBeVisible()
    expect(screen.getByText(`${t('prediction')}: ${t('noMatch')}`)).toBeVisible()
    expect(screen.getByRole('combobox')).toHaveValue('')
    change(screen.getByRole('combobox'), 'true')
    click('save')
    expect(localStorage.getItem(localStorage.key(0) ?? '')).not.toContain('AI annotation')
    change(screen.getByRole('textbox', { name: t('expression') }), 'value == 30')
    expect(screen.queryByText(`${t('prediction')}: ${t('noMatch')}`)).not.toBeInTheDocument()
    click('run')
    await waitFor(() => expect(button('run')).toBeEnabled())
    expect(preview).toHaveBeenCalledExactlyOnceWith('value == 30', [{ point, expected: true }])
    expect(screen.getByText(i18n.t('aiTask.ruleMismatch'))).toBeVisible()
    expect(model).not.toHaveBeenCalled()
  })
})
