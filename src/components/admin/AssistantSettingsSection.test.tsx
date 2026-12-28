// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ProviderSettings } from '@/components/admin/AssistantSettingsSection'
import i18n from '@/i18n'
import { type EgressEntry, loadEgressLog, modelGrantEpoch, recordEgress } from '@/lib/aiEgress'
import * as storage from '@/lib/assistantStorage'
import type { AssistantProvider } from '@/types/assistant'

const t = (key: string) => i18n.t(key)
const button = (key: string) => screen.getByRole('button', { name: t(key) })
const full = { id: 'first', name: 'p', baseUrl: 'http://llm.test/v1', model: 'm' }
const second = { ...full, id: 'second', baseUrl: 'https://other.test/v1', model: 'm2' }

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  localStorage.clear()
  sessionStorage.clear()
})

function setup(providers: AssistantProvider[] = [], selected: string | null = null) {
  const onChange = vi.fn<(list: AssistantProvider[], sel: string | null) => void>()
  render(<ProviderSettings providers={providers} selected={selected} onChange={onChange} />)
  return onChange
}

function change(key: string, value: string) {
  fireEvent.change(screen.getByLabelText(t(`assistant.settings.${key}`)), { target: { value } })
}

describe('ProviderSettings', () => {
  it('adds an unsaved row and saves by stable ID without automatically selecting it', () => {
    const onChange = setup()
    expect(screen.getByText(t('assistant.settings.empty'))).toBeVisible()
    expect(screen.queryByRole('button', { name: t('assistant.settings.save') })).toBeNull()
    fireEvent.click(button('assistant.settings.add'))
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.getByLabelText(t('assistant.settings.name'))).toHaveValue('')
    expect(button('assistant.settings.select')).toBeDisabled()
    change('name', 'local')
    change('model', 'qwen')
    change('baseUrl', 'http://10.0.0.7/v1')
    fireEvent.click(button('assistant.settings.save'))
    const [list, selection] = onChange.mock.calls[0]
    expect(list).toEqual([
      { id: expect.any(String), name: 'local', baseUrl: 'http://10.0.0.7/v1', model: 'qwen' },
    ])
    expect(selection).toBeNull()
    fireEvent.click(button('assistant.settings.select'))
    expect(onChange).toHaveBeenLastCalledWith(list, list[0].id)
  })

  it('validates only the edited row while typing, then checks every draft before selection', () => {
    const onChange = setup([full, second], full.id)
    const name = screen.getAllByLabelText<HTMLInputElement>(t('assistant.settings.name'))[0]
    const validate = vi.spyOn(storage, 'isProviderUrl')
    name.focus()
    fireEvent.change(name, { target: { value: 'alpha', selectionStart: 2, selectionEnd: 2 } })
    expect(name).toHaveFocus()
    expect(name.selectionStart).toBe(2)
    expect(validate).toHaveBeenCalledExactlyOnceWith(full.baseUrl)
    expect(onChange).not.toHaveBeenCalled()

    const selectOther = button('assistant.settings.select')
    fireEvent.change(name, { target: { value: '' } })
    fireEvent.click(selectOther)
    expect(screen.getByRole('alert')).toHaveTextContent(t('modelPolicy.invalidProvider'))
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.change(name, { target: { value: 'renamed' } })
    fireEvent.click(selectOther)
    expect(onChange).toHaveBeenCalledExactlyOnceWith(
      [{ ...full, name: 'renamed' }, second],
      second.id,
    )
  })

  it('keeps focus and selection through edits, locale changes and a preceding removal', async () => {
    const onChange = setup([full, second], second.id)
    const original = i18n.language
    const model = screen.getAllByLabelText<HTMLInputElement>(t('assistant.settings.model'))[1]
    model.focus()
    model.setSelectionRange(0, 1)
    fireEvent.change(screen.getAllByLabelText(t('assistant.settings.name'))[0], {
      target: { value: 'other draft' },
    })
    try {
      await act(async () => {
        await i18n.changeLanguage(original === 'en' ? 'zh-CN' : 'en')
      })
      expect(screen.getAllByLabelText(t('assistant.settings.model'))[1]).toBe(model)
      fireEvent.click(screen.getAllByRole('button', { name: t('assistant.settings.remove') })[0])
      expect(onChange).toHaveBeenCalledExactlyOnceWith([second], second.id)
      expect(screen.getByLabelText(t('assistant.settings.model'))).toBe(model)
      expect(model).toHaveFocus()
      expect([model.selectionStart, model.selectionEnd]).toEqual([0, 1])
      expect(button('assistant.settings.selected')).toHaveAttribute('aria-pressed', 'true')
    } finally {
      await act(async () => {
        await i18n.changeLanguage(original)
      })
    }
  })

  it('uses the latest saved providers, selection and callback when removing an unchanged row', () => {
    const firstSave = vi.fn()
    const nextSave = vi.fn()
    const { rerender } = render(
      <ProviderSettings providers={[full, second]} selected={null} onChange={firstSave} />,
    )
    const saved = { ...second, name: 'saved' }
    rerender(
      <ProviderSettings providers={[full, saved]} selected={second.id} onChange={nextSave} />,
    )
    fireEvent.click(screen.getAllByRole('button', { name: t('assistant.settings.remove') })[0])
    expect(firstSave).not.toHaveBeenCalled()
    expect(nextSave).toHaveBeenCalledExactlyOnceWith([saved], second.id)
  })

  it('keeps a selected ID on rename and preserves both credentials and opt-in on that row', () => {
    const headers = { 'X-Org': 'fixture-only' }
    const onChange = setup(
      [{ ...full, headers, persistSecrets: true, apiKey: 'local-key' }],
      full.id,
    )
    change('name', 'renamed')
    expect(button('assistant.settings.selected')).toHaveAttribute('aria-pressed', 'true')
    const remember = screen.getByRole('checkbox', { name: t('modelPolicy.remember') })
    expect(remember).toBeChecked()
    fireEvent.click(remember)
    fireEvent.click(button('assistant.settings.save'))
    expect(onChange).toHaveBeenCalledWith(
      [{ ...full, name: 'renamed', apiKey: 'local-key', headers, persistSecrets: false }],
      full.id,
    )
  })

  it('keeps the key and explicit opt-in on the chosen row even for duplicate names', () => {
    const onChange = setup([full, second])
    const group = within(screen.getAllByRole('group')[1])
    const key = group.getByLabelText(t('assistant.settings.apiKey'))
    expect(key).toHaveAttribute('type', 'password')
    expect(key).toHaveAccessibleDescription(t('modelPolicy.secretNotice'))
    const remember = group.getByRole('checkbox', { name: t('modelPolicy.remember') })
    expect(remember).not.toBeChecked()
    expect(remember).toHaveAccessibleDescription(t('modelPolicy.secretNotice'))
    fireEvent.change(key, { target: { value: 'sk-second' } })
    fireEvent.click(remember)
    fireEvent.click(group.getByRole('button', { name: t('assistant.settings.select') }))
    expect(onChange).toHaveBeenCalledWith(
      [full, { ...second, apiKey: 'sk-second', persistSecrets: true }],
      second.id,
    )
  })

  it('removes the selected row without selecting its namesake or committing other drafts', () => {
    const onChange = setup([full, second], full.id)
    fireEvent.change(screen.getAllByLabelText(t('assistant.settings.apiKey'))[1], {
      target: { value: 'still-a-draft' },
    })
    fireEvent.click(screen.getAllByRole('button', { name: t('assistant.settings.remove') })[0])
    expect(onChange).toHaveBeenCalledWith([second], null)
    expect(screen.getByLabelText(t('assistant.settings.apiKey'))).toHaveValue('still-a-draft')
    expect(button('assistant.settings.select')).toBeEnabled()
  })

  it('removes the last saved provider even when it was not selected', () => {
    const onChange = setup([full])
    fireEvent.click(button('assistant.settings.remove'))
    expect(onChange).toHaveBeenCalledWith([], null)
    expect(screen.getByText(t('assistant.settings.empty'))).toBeVisible()
  })

  it('keeps invalid drafts visible without silently removing an existing provider', () => {
    const onChange = setup([full], full.id)
    change('baseUrl', 'https://gateway.test/v1?token=fake')
    expect(button('assistant.settings.selected')).toBeDisabled()
    fireEvent.click(button('assistant.settings.save'))
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent(t('modelPolicy.invalidProvider'))
    change('baseUrl', '')
    fireEvent.click(button('assistant.settings.save'))
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.getByLabelText(t('assistant.settings.name'))).toHaveValue(full.name)
  })

  it('keeps the draft and allows retry after a failed save or removal', () => {
    const onChange = setup([full], full.id)
    change('name', 'new name')
    onChange.mockImplementation(() => {
      throw new Error('private data')
    })
    for (const action of ['save', 'remove']) {
      fireEvent.click(button(`assistant.settings.${action}`))
      expect(screen.getByRole('alert')).toHaveTextContent(t('modelPolicy.saveError'))
      expect(screen.getByLabelText(t('assistant.settings.name'))).toHaveValue('new name')
      expect(screen.queryByText(/private data/)).toBeNull()
    }
    onChange.mockReset()
    fireEvent.click(button('assistant.settings.save'))
    expect(screen.getByRole('status')).toHaveTextContent(t('modelPolicy.saved'))
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

const entry: EgressEntry = {
  at: '2026-10-10T11:12:13.000Z',
  host: 'gateway.test',
  bytes: 342,
  status: 'attempted',
  kind: 'assistant-chat',
  model: 'demo-model',
  siteId: 'fixture-site',
  categories: ['conversation'],
  providerId: 'provider-id',
  taskId: 'task-id',
  requestId: 'request-id',
}

describe('Model request permissions', () => {
  it('resets grants independently of the log, with no host allowlist controls', () => {
    localStorage.setItem('corec_ai_allowed_hosts', JSON.stringify(['legacy.test']))
    recordEgress(entry)
    const before = modelGrantEpoch()
    const onChange = setup()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByText(/legacy\.test/)).toBeNull()
    fireEvent.click(button('modelPolicy.revokeGrants'))
    expect(modelGrantEpoch()).toBe(before + 1)
    expect(screen.getByRole('status')).toHaveTextContent(t('modelPolicy.grantsRevoked'))
    expect(loadEgressLog()).toEqual([entry])
    expect(onChange).not.toHaveBeenCalled()
  })

  it('shows only request metadata, refreshes outcomes and clears history without revoking', () => {
    const before = modelGrantEpoch()
    const row = { ...entry, headers: { Auth: 'secret value' }, payload: 'private prompt' }
    localStorage.setItem('corec_ai_egress', JSON.stringify([row]))
    setup()
    const item = screen.getByRole('listitem')
    expect(item).toHaveTextContent(t('modelPolicy.status.attempted'))
    expect(item).toHaveTextContent(t('aiTask.data.conversation'))
    for (const text of [
      'gateway.test',
      '342',
      'demo-model',
      'fixture-site',
      'assistant-chat',
      'provider-id',
      'task-id',
      'request-id',
    ]) {
      expect(item).toHaveTextContent(text)
    }
    expect(item).not.toHaveTextContent(/secret value|private prompt/)
    recordEgress({ ...entry, status: 'completed' })
    fireEvent.click(button('common.refresh'))
    expect(screen.getByRole('listitem')).toHaveTextContent(t('modelPolicy.status.completed'))
    fireEvent.click(button('modelPolicy.clearLog'))
    expect(loadEgressLog()).toEqual([])
    expect(screen.queryByRole('listitem')).toBeNull()
    expect(screen.getByRole('status')).toHaveTextContent(t('modelPolicy.logCleared'))
    expect(modelGrantEpoch()).toBe(before)
  })

  it('does not report a successful clear on a storage error', () => {
    recordEgress(entry)
    setup()
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    fireEvent.click(button('modelPolicy.clearLog'))
    expect(screen.getByRole('status')).toHaveTextContent(t('modelPolicy.clearError'))
    expect(screen.getByRole('listitem')).toBeVisible()
  })
})
