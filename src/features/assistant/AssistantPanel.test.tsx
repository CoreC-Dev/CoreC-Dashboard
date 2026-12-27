// @vitest-environment jsdom
// The chat box must never be a way around the authorization rules that the
// tool layer enforces. These tests pin the two visible consequences:
//  - with no provider configured, it says so instead of rendering a dead input;
//  - with no provider there is no way to reach a tool call at all.
import { cleanup, configure, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setActiveConnection } from '@/api/activeConnection'
import { AssistantPanel } from '@/features/assistant/AssistantPanel'
import i18n from '@/i18n'
import { useAssistantStore } from '@/stores/assistantStore'
import { useConnectionStore } from '@/stores/connectionStore'

const streamChat = vi.fn()
vi.mock('@/features/assistant/provider', () => ({
  streamChat: (...args: unknown[]) => streamChat(...args),
  estimateChatRequestBytes: () => 123,
}))

configure({ asyncUtilTimeout: 4000 })

const t = (key: string) => i18n.t(key)

/**
 * Seeds the store the way the app does: through setProviders, which also
 * writes localStorage.
 */
function loadStore(providers: { name: string; baseUrl: string; model: string }[]) {
  localStorage.clear()
  useAssistantStore.setState({ providers: [], selected: null, allowWrite: false })
  if (providers.length > 0) {
    useAssistantStore.getState().setProviders(
      providers.map((p, i) => ({ ...p, id: `p${i}` })),
      'p0',
    )
  }
}

beforeEach(() => {
  useConnectionStore.getState().setConnected(true)
  setActiveConnection({ instanceId: 'a', baseUrl: 'http://corec.test', secret: '' })
  loadStore([])
  streamChat.mockReset()
})

afterEach(() => {
  cleanup()
  setActiveConnection(null)
  localStorage.clear()
  vi.restoreAllMocks()
})

describe('AssistantPanel', () => {
  it('renders a labeled in-flow launcher without a floating overlay', () => {
    render(<AssistantPanel />)

    const open = screen.getByLabelText(t('assistant.open'))
    expect(open.className).toContain('flex')
    expect(open.className).not.toContain('hidden')
    expect(open.className).not.toContain('fixed')
    expect(open.textContent).toContain(t('assistant.launcher'))
  })

  it('opens with an explanation, not a dead input, when no provider is configured', () => {
    render(
      <MemoryRouter>
        <AssistantPanel />
      </MemoryRouter>,
    )

    fireEvent.click(screen.getByRole('button', { name: t('assistant.open') }))

    expect(screen.getByText(t('assistant.noProvider'))).toBeTruthy()
    expect(
      screen.getByRole('link', { name: t('assistant.settingsLink') }).getAttribute('href'),
    ).toBe('/settings')
    // No way to type a message that could never be sent.
    expect(screen.queryByLabelText(t('assistant.placeholder'))).toBeNull()
  })

  it('offers the composer once a provider exists', () => {
    loadStore([{ name: 'local', baseUrl: 'http://llm.test/v1', model: 'm' }])
    render(<AssistantPanel />)

    fireEvent.click(screen.getByRole('button', { name: t('assistant.open') }))

    expect(screen.getByLabelText(t('assistant.placeholder'))).toBeTruthy()
    expect(screen.getByText(t('assistant.intro'))).toBeTruthy()
  })

  it('keeps the composer disabled for an empty message', () => {
    loadStore([{ name: 'local', baseUrl: 'http://llm.test/v1', model: 'm' }])
    render(<AssistantPanel />)

    fireEvent.click(screen.getByRole('button', { name: t('assistant.open') }))
    const send = screen.getByRole('button', { name: t('assistant.send') }) as HTMLButtonElement

    expect(send.disabled).toBe(true)
  })

  it.each([true, false])(
    'shows external host, bytes, categories and completes an approval choice (%s)',
    async (approve) => {
      loadStore([{ name: 'external', baseUrl: 'https://llm.test/v1', model: 'm' }])
      streamChat.mockImplementation(
        async (_provider, _history, _tools, onDelta, signal, options) => {
          await options.beforeSend({ host: 'llm.test', external: true, requestBytes: 123 }, signal)
          onDelta('Synthetic answer')
          return { content: 'Synthetic answer', toolCalls: [] }
        },
      )
      render(
        <MemoryRouter>
          <AssistantPanel />
        </MemoryRouter>,
      )
      fireEvent.click(screen.getByRole('button', { name: t('assistant.open') }))
      fireEvent.change(screen.getByLabelText(t('assistant.placeholder')), {
        target: { value: 'synthetic question' },
      })
      const input = screen.getByLabelText(t('assistant.placeholder'))
      fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
      fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })
      expect(streamChat).not.toHaveBeenCalled()
      fireEvent.click(screen.getByRole('button', { name: t('assistant.send') }))
      expect(await screen.findByText(t('aiTask.egressTitle'))).toBeTruthy()
      expect(screen.getByText(i18n.t('aiTask.egressBytes', { bytes: 123 }))).toBeTruthy()
      expect(
        screen.getByText((value) => value.includes(t('aiTask.data.conversation'))),
      ).toBeTruthy()
      expect(screen.getByText(/llm.test/)).toBeTruthy()
      fireEvent.click(
        screen.getByRole('button', {
          name: t(approve ? 'aiTask.egressOnce' : 'aiTask.egressCancel'),
        }),
      )
      await waitFor(() => expect(screen.queryByText(t('aiTask.egressTitle'))).toBeNull())
      await waitFor(() =>
        expect(
          (screen.getByLabelText(t('assistant.placeholder')) as HTMLInputElement).disabled,
        ).toBe(false),
      )
      expect(screen.queryByText(t('aiTask.egressAllow'))).toBeNull()
      expect((input as HTMLInputElement).value).toBe(approve ? '' : 'synthetic question')
      if (approve) expect(screen.getByText(t('assistant.unverified'))).toBeTruthy()
    },
  )
})
