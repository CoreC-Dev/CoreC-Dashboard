// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InstanceExportDialog } from '@/components/home/InstanceExportDialog'
import { InstanceImportDialog } from '@/components/home/InstanceImportDialog'
import { InstanceDialog } from '@/features/home/InstanceDialog'
import i18n from '@/i18n'
import { useInstanceStore } from '@/stores/instanceStore'

const t = i18n.t.bind(i18n)
const target = {
  id: 'one',
  name: 'Plant',
  baseUrl: 'http://local',
  secret: 'key-first',
  useProxy: 'proxy' as const,
  createdAt: '',
  sortOrder: 1,
}
const request = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>()
const json = (status: number) =>
  Response.json({ status: 'running', drivers: 1, transports: 2 }, { status })

beforeEach(() => {
  vi.stubGlobal('fetch', request)
  request.mockReset().mockImplementation(async () => json(503))
  useInstanceStore.setState({ instances: [target], probing: {}, probeErrors: {} })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('instance dialog sessions', () => {
  it('does not carry secret disclosure or export opt-in across controlled closes', () => {
    const edit = (open: boolean) => (
      <InstanceDialog open={open} onOpenChange={vi.fn()} instance={target} onSubmit={vi.fn()} />
    )
    const view = render(edit(true))
    fireEvent.click(screen.getByRole('button', { name: t('instances.showSecret') }))
    expect(screen.getByLabelText(t('instances.secretToken'))).toHaveAttribute('type', 'text')
    view.rerender(edit(false))
    view.rerender(edit(true))
    expect(screen.getByLabelText(t('instances.secretToken'))).toHaveAttribute('type', 'password')
    const exportDialog = (open: boolean) => (
      <InstanceExportDialog open={open} onOpenChange={vi.fn()} />
    )
    view.rerender(exportDialog(true))
    fireEvent.click(screen.getByRole('checkbox'))
    expect(screen.getByRole('checkbox')).toBeChecked()
    fireEvent.click(screen.getByRole('button', { name: t('common.cancel') }))
    view.rerender(exportDialog(false))
    view.rerender(exportDialog(true))
    expect(screen.getByRole('checkbox')).not.toBeChecked()
    expect(screen.queryByText(t('instances.includeSecretsWarning'))).not.toBeInTheDocument()
  })

  it('previews missing keys, conflicting modes and invalid entries, merges once, then clears source and feedback', () => {
    const dialog = (open: boolean) => <InstanceImportDialog open={open} onOpenChange={vi.fn()} />
    const view = render(dialog(true))
    const source = JSON.stringify([
      { ...target, useProxy: 'direct' },
      { id: 'two', name: 'Second', baseUrl: 'http://second', useProxy: 'direct' },
      { ...target, id: 'three', useProxy: 'invalid' },
    ])
    fireEvent.change(screen.getByRole('textbox'), { target: { value: source } })
    expect(
      screen.getByText(
        t('instances.importPreview', { added: 1, missing: 1, skipped: 1, invalid: 1 }),
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        t('instances.importModes', { auto: 0, direct: 1, proxy: 0, differentMode: 1 }),
      ),
    ).toBeInTheDocument()
    expect(useInstanceStore.getState().instances).toHaveLength(1)
    const commit = screen.getByRole('button', { name: t('instances.import') })
    fireEvent.click(commit)
    fireEvent.click(commit)
    expect(useInstanceStore.getState().instances.map((i) => i.useProxy)).toEqual([
      'proxy',
      'direct',
    ])
    expect(screen.getByRole('status')).toBeInTheDocument()
    view.rerender(dialog(false))
    view.rerender(dialog(true))
    expect(screen.getByRole('textbox')).toHaveValue('')
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('cancels the success timer on external close and does not close the next import', () => {
    vi.useFakeTimers()
    const changed = vi.fn()
    const dialog = (open: boolean) => <InstanceImportDialog open={open} onOpenChange={changed} />
    const view = render(dialog(true))
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: JSON.stringify([{ ...target, id: 'two', name: 'Second' }]) },
    })
    fireEvent.click(screen.getByRole('button', { name: t('instances.import') }))
    view.rerender(dialog(false))
    view.rerender(dialog(true))
    act(() => {
      vi.advanceTimersByTime(2000)
    })
    expect(changed).not.toHaveBeenCalled()
    expect(screen.getByRole('textbox')).toHaveValue('')
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('does not allow an older success to save edited connection fields, even when fetch ignores abort', async () => {
    const save = vi.fn()
    render(<InstanceDialog open onOpenChange={vi.fn()} onSubmit={save} />)
    fireEvent.change(screen.getByLabelText(t('instances.secretToken')), {
      target: { value: 'key-first' },
    })
    let finish!: (response: Response) => void
    request.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    const connect = screen.getByRole('button', { name: t('instances.connectAdd') })
    await act(async () => {
      fireEvent.click(connect)
    })
    expect(connect).toBeDisabled()
    fireEvent.change(screen.getByLabelText(t('instances.proxyMode')), {
      target: { value: 'direct' },
    })
    expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true)
    await act(async () => {
      fireEvent.click(connect)
    })
    expect(screen.getByText(t('instances.probeUnavailable'))).toBeInTheDocument()
    await act(async () => {
      finish(json(200))
    })
    expect(save).not.toHaveBeenCalled()
    expect(screen.getByText(t('instances.probeUnavailable'))).toBeInTheDocument()
    request.mockImplementationOnce(async () => json(200))
    await act(async () => {
      fireEvent.click(connect)
    })
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ name: '127.0.0.1:9090', useProxy: 'direct' }),
      expect.objectContaining({ status: 'running' }),
    )
  })
})
