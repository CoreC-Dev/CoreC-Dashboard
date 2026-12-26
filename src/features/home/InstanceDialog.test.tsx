// @vitest-environment jsdom
//
// InstanceDialog form validation.
//
// Tests exercise the rendered form and the actual pinned probe requests.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InstanceDialog } from '@/features/home/InstanceDialog'
import i18n from '@/i18n'

// Radix renders the dialog into a portal on document.body; without explicit
// cleanup the portals accumulate across tests and queries match stale copies.
afterEach(cleanup)

// Locale-agnostic lookup: the component renders with the same global i18n
// instance, so resolving the expected strings through it keeps assertions
// stable regardless of the saved locale.
const t = i18n.t.bind(i18n)

function renderDialog() {
  const onSubmit = vi.fn()
  const onOpenChange = vi.fn()
  render(<InstanceDialog open onOpenChange={onOpenChange} onSubmit={onSubmit} />)
  return { onSubmit, onOpenChange }
}

const nameInput = () => screen.getByPlaceholderText(t('instances.namePlaceholder'))
const baseUrlInput = () => screen.getByLabelText(t('instances.serverUrl'))
const secretInput = () => screen.getByLabelText(t('instances.secretToken'))
const submitButton = () => screen.getByRole('button', { name: t('instances.connectAdd') })

async function typeIn(element: HTMLElement, value: string) {
  await act(async () => {
    fireEvent.change(element, { target: { value } })
  })
}

async function submit() {
  await act(async () => {
    fireEvent.click(submitButton())
  })
}

// Suite timeout raised above the 5s default for heavy render load.
describe('InstanceDialog form validation', { timeout: 15_000 }, () => {
  it('requires only URL and key and describes the actual secret input with unique IDs', async () => {
    renderDialog()
    await submit()
    expect(screen.queryByText(t('instances.nameRequired'))).not.toBeInTheDocument()
    const key = secretInput()
    expect(key).toHaveAttribute('aria-invalid', 'true')
    expect(key).toHaveAccessibleDescription(expect.stringContaining(t('instances.secretMin')))
    const ids = [...document.querySelectorAll('[id]')].map((node) => node.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(screen.getByLabelText(t('instances.proxyMode')).closest('details')).not.toHaveAttribute(
      'open',
    )
  })

  it('shows an error when baseUrl is not an http/https URL', async () => {
    renderDialog()
    await typeIn(baseUrlInput(), 'ftp://bad.example')
    await submit()
    await waitFor(() => {
      expect(screen.getByText(t('instances.urlInvalid'))).toBeInTheDocument()
    })
  })

  it('shows an error when secret is shorter than 8 characters', async () => {
    renderDialog()
    await submit()
    await waitFor(() => {
      expect(screen.getByText(t('instances.secretMin'))).toBeInTheDocument()
    })
  })

  it('calls onSubmit with normalized data when input is valid', async () => {
    const { onSubmit } = renderDialog()
    // baseUrl defaults to DEFAULT_COREC_URL (http://127.0.0.1:9090) which is valid.
    await typeIn(nameInput(), 'Test Instance')
    await typeIn(secretInput(), 'secret123')
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: t('instances.saveLater') }))
    })
    expect(onSubmit).toHaveBeenCalledWith({
      connectLater: true,
      name: 'Test Instance',
      baseUrl: 'http://127.0.0.1:9090',
      secret: 'secret123',
      useProxy: 'auto',
      color: undefined,
      notes: undefined,
      tags: undefined,
    })
  })

  it('blocks submit when input is invalid', async () => {
    const { onSubmit } = renderDialog()
    await submit()
    await waitFor(() => {
      expect(screen.getByText(t('instances.secretMin'))).toBeInTheDocument()
    })
    expect(onSubmit).not.toHaveBeenCalled()
  })

  // The secret field must explain where the key comes from.
  it('shows the secret-location hint under the API key field', () => {
    renderDialog()
    expect(screen.getByText(t('instances.secretHint'))).toBeInTheDocument()
  })

  // The connection-mode select must explain its three options.
  it('explains the connection modes under the select', () => {
    renderDialog()
    expect(screen.getByText(t('instances.proxyModeHint'))).toBeInTheDocument()
    // The copy must not leak the internal file name in either pack.
    expect(i18n.t('instances.proxyModeHint')).not.toContain('server.mjs')
    expect(i18n.t('instances.proxyModeProxy')).not.toContain('server.mjs')
  })

  // The dialog must disclose where the key is stored before the operator
  // saves it.
  it('discloses plain-text local storage under the API key field', () => {
    renderDialog()
    expect(screen.getByText(t('instances.secretStorageNote'))).toBeInTheDocument()
  })

  // The API-key field must opt out of browser/password-manager login
  // heuristics.
  it('suppresses password-manager save/fill on the API key field', () => {
    renderDialog()
    const input = secretInput()
    expect(input).toHaveAttribute('autocomplete', 'off')
    expect(input).toHaveAttribute('name', 'corec-api-secret')
    // 1Password honors this opt-out flag on its own initiative.
    expect(input).toHaveAttribute('data-1p-ignore')
  })
})

// A one-shot "test connection" in the add/edit dialog: the operator
// verifies address + key BEFORE saving instead of discovering a bad key
// only after entering the instance. Exercises the same authenticated probe
// as the homepage card (mocked here at the fetch boundary).
describe('InstanceDialog — test connection', { timeout: 15_000 }, () => {
  const mockFetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>()
  globalThis.fetch = mockFetch as unknown as typeof globalThis.fetch

  function jsonRes(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    })
  }

  beforeEach(() => {
    mockFetch.mockReset()
  })

  /** Healthy GET / + 200 /stats; per-URL overrides for failure cases. */
  function mockProbe(overrides: Record<string, Response> = {}) {
    mockFetch.mockImplementation((url: string) => {
      if (url in overrides) return Promise.resolve(overrides[url])
      if (url === '/corec-proxy/') {
        return Promise.resolve(
          jsonRes({ name: 'edge', version: '1.2.3', status: 'running', uptime: '1h' }),
        )
      }
      return Promise.resolve(jsonRes({ drivers: 0 }))
    })
  }

  async function clickTest() {
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: t('instances.testConnection') }))
    })
  }

  it('reports success with the server version and does not submit', async () => {
    mockProbe()
    const { onSubmit } = renderDialog()
    await typeIn(secretInput(), 'secret123')

    await clickTest()

    await waitFor(() => {
      expect(screen.getByText(t('instances.testSuccess', { version: '1.2.3' }))).toBeInTheDocument()
    })
    // The test is a preview only — saving stays a separate explicit action.
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it("reports a rejected key as 'unauthorized' with the card's copy", async () => {
    mockProbe({ '/corec-proxy/stats': jsonRes({ error: 'unauthorized' }, 401) })
    renderDialog()
    await typeIn(secretInput(), 'secret123')

    await clickTest()

    await waitFor(() => {
      expect(screen.getByText(t('instances.probeUnauthorized'))).toBeInTheDocument()
    })
  })

  it('does not block saving after a failed test', async () => {
    mockProbe({ '/corec-proxy/stats': jsonRes({ error: 'unauthorized' }, 401) })
    const { onSubmit } = renderDialog()
    await typeIn(nameInput(), 'Test Instance')
    await typeIn(secretInput(), 'secret123')

    await clickTest()
    await waitFor(() => {
      expect(screen.getByText(t('instances.probeUnauthorized'))).toBeInTheDocument()
    })

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: t('instances.saveLater') }))
    })
    expect(onSubmit).toHaveBeenCalledTimes(1)
  })

  it('invalidates a stale verdict when the connection fields change', async () => {
    mockProbe()
    renderDialog()
    await typeIn(secretInput(), 'secret123')
    await clickTest()
    await waitFor(() => {
      expect(screen.getByText(t('instances.testSuccess', { version: '1.2.3' }))).toBeInTheDocument()
    })

    // Editing the address must clear the green verdict — it no longer
    // describes the values in the form.
    await typeIn(baseUrlInput(), 'http://10.0.0.5:9090')
    expect(
      screen.queryByText(t('instances.testSuccess', { version: '1.2.3' })),
    ).not.toBeInTheDocument()
  })
})

// The color swatches' aria-label/title must resolve through the language
// packs.
describe('InstanceDialog — localized color swatch labels', { timeout: 15_000 }, () => {
  it('labels every color swatch with the translated color name', () => {
    renderDialog()
    fireEvent.click(screen.getByText(/.+/, { selector: 'summary' }))

    for (const key of [
      'instances.colorDefault',
      'instances.colorBlue',
      'instances.colorGreen',
      'instances.colorAmber',
      'instances.colorRed',
      'instances.colorPurple',
      'instances.colorPink',
    ]) {
      const swatch = screen.getByRole('button', { name: t(key) })
      expect(swatch).toHaveAttribute('title', t(key))
    }
  })
})

// The show/hide-secret toggle must reference existing, translated keys.
describe('InstanceDialog — secret visibility toggle label', { timeout: 15_000 }, () => {
  it('announces show/hide with translated, existing keys', () => {
    renderDialog()

    const toggle = secretInput().parentElement?.querySelector('button')
    expect(toggle).toBeTruthy()
    expect(toggle).toHaveAttribute('aria-label', t('instances.showSecret'))
    // The key must actually resolve — a missing key echoes the key itself.
    expect(t('instances.showSecret')).not.toBe('instances.showSecret')
    expect(t('instances.hideSecret')).not.toBe('instances.hideSecret')
  })
})
