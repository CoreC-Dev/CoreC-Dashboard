// @vitest-environment jsdom
// The chat box must never be a way around the authorization rules that the
// tool layer enforces. These tests pin the two visible consequences:
//  - with no provider configured, it says so instead of rendering a dead input;
//  - with no provider there is no way to reach a tool call at all.
import { cleanup, configure, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AssistantPanel } from '@/features/assistant/AssistantPanel'
import i18n from '@/i18n'
import { isHostAllowed } from '@/lib/aiEgress'
import { useAssistantStore } from '@/stores/assistantStore'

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
    useAssistantStore.getState().setProviders(providers, providers[0]?.name ?? null)
  }
}

beforeEach(() => {
  loadStore([])
  streamChat.mockReset()
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.restoreAllMocks()
})

describe('AssistantPanel', () => {
  it('renders the floating entry button on mobile viewports (no desktop-only visibility class)', () => {
    render(<AssistantPanel />)

    const open = screen.getByLabelText(t('assistant.open'))
    expect(open.className).toContain('flex')
    expect(open.className).not.toContain('hidden')
  })

  it('opens with an explanation, not a dead input, when no provider is configured', () => {
    render(<AssistantPanel />)

    fireEvent.click(screen.getByRole('button', { name: t('assistant.open') }))

    expect(screen.getByText(t('assistant.noProvider'))).toBeTruthy()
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
      fireEvent.click(screen.getByRole('button', { name: t('assistant.send') }))
      expect(await screen.findByText(t('aiTask.egressTitle'))).toBeTruthy()
      expect(screen.getByText(i18n.t('aiTask.egressBytes', { bytes: 123 }))).toBeTruthy()
      expect(screen.getByText(/assistant_conversation_and_tool_results/)).toBeTruthy()
      expect(screen.getByText(/llm.test/)).toBeTruthy()
      fireEvent.click(
        screen.getByRole('button', {
          name: t(approve ? 'aiTask.egressAllow' : 'aiTask.egressCancel'),
        }),
      )
      await waitFor(() => expect(screen.queryByText(t('aiTask.egressTitle'))).toBeNull())
      await waitFor(() =>
        expect(
          (screen.getByLabelText(t('assistant.placeholder')) as HTMLInputElement).disabled,
        ).toBe(false),
      )
      expect(isHostAllowed('llm.test')).toBe(approve)
    },
  )
})
