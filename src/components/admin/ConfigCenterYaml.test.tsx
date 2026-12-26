// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { ChangeHistoryCard, YamlEditorCard } from '@/components/admin/ConfigCenterYaml'
import i18n from '@/i18n'
import { useConfigDraftStore } from '@/stores/configDraftStore'

type Cursor = { column: number; lineNumber: number }
const mount = vi.hoisted(() => vi.fn())
vi.mock('@/stores/themeStore', () => ({ useThemeStore: () => ({ resolvedTheme: 'light' }) }))
vi.mock('@monaco-editor/react', () => ({
  default: (props: { value: string }) => {
    mount(props)
    return <div>{props.value}</div>
  },
}))

beforeAll(async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  await i18n.changeLanguage('en')
})
afterEach(() => {
  cleanup()
  mount.mockClear()
})

it('restores the Monaco cursor across unmounts and disconnects the old listener', () => {
  const change = vi.fn()
  const view = () => render(<YamlEditorCard yamlContent="text" onYamlChange={change} />)
  const first = view()
  const listener = { dispose: vi.fn() }
  const editor = {
    setPosition: vi.fn(),
    revealPositionInCenterIfOutsideViewport: vi.fn(),
    onDidChangeCursorPosition: vi.fn<(_: (event: { position: Cursor }) => void) => typeof listener>(
      () => listener,
    ),
    onDidDispose: vi.fn<(_: () => void) => void>(),
  }
  const initial = mount.mock.lastCall?.[0]
  initial.onMount(editor)
  expect(initial.saveViewState).toBe(false)
  initial.onChange(undefined)
  expect(change).toHaveBeenCalledWith('')
  const position = { lineNumber: 8, column: 11 }
  editor.onDidChangeCursorPosition.mock.calls[0][0]({ position })
  expect(useConfigDraftStore.getState().cursor).toEqual(position)
  editor.onDidDispose.mock.calls[0][0]()
  expect(listener.dispose).toHaveBeenCalledOnce()
  first.unmount()
  view()
  mount.mock.lastCall?.[0].onMount(editor)
  expect(editor.setPosition).toHaveBeenCalledWith(position)
  expect(editor.revealPositionInCenterIfOutsideViewport).toHaveBeenCalledWith(position)
})

it('shows source versions and never leaves a previous connection’s preview visible', () => {
  const history = [
    { timestamp: 1, yaml: 'private text', etag: '"original"', action: 'PUT /configs' },
  ]
  const onRestore = vi.fn()
  const onClear = vi.fn()
  const { rerender } = render(
    <ChangeHistoryCard history={history} onRestore={onRestore} onClear={onClear} />,
  )
  expect(screen.getByText(/original/)).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Load into editor' }))
  expect(onRestore).toHaveBeenCalledWith(history[0])
  fireEvent.click(screen.getByRole('button', { name: 'Preview Snapshot' }))
  expect(screen.getByText('private text')).toBeInTheDocument()
  rerender(<ChangeHistoryCard history={[]} onRestore={onRestore} onClear={onClear} />)
  expect(screen.queryByText('private text')).not.toBeInTheDocument()
})
