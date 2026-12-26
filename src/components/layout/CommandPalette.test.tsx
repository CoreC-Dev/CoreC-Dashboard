// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CommandPalette } from '@/components/layout/CommandPalette'
import i18n from '@/i18n'
import { useUiStore } from '@/stores/uiStore'

vi.mock('@/api/hooks', () => ({
  useDrivers: () => ({ data: { drivers: [{ name: 'PLC/A', type: 'modbus' }] } }),
  useTransports: () => ({ data: { transports: [{ name: 'upstream', type: 'mqtt' }] } }),
}))

function Shell() {
  const { pathname } = useLocation()
  return (
    <>
      <button type="button" onClick={() => useUiStore.getState().setCommandOpen(true)}>
        Open
      </button>
      <span data-testid="path">{pathname}</span>
      <CommandPalette />
    </>
  )
}

beforeEach(async () => {
  await i18n.changeLanguage('zh-CN')
  render(
    <MemoryRouter initialEntries={['/corec/a/monitor/tags']}>
      <Routes>
        <Route path="/corec/:id/*" element={<Shell />} />
      </Routes>
    </MemoryRouter>,
  )
})

afterEach(cleanup)

function open() {
  fireEvent.keyDown(window, { ctrlKey: true, key: 'k' })
  const input = screen.getByRole('combobox', { name: i18n.t('command.placeholder') })
  expect(input).toHaveFocus()
  return input
}

it('leaves composition, candidate selection and IME dismissal to the input method', () => {
  fireEvent.keyDown(window, { ctrlKey: true, key: 'k', isComposing: true })
  expect(screen.queryByRole('dialog')).toBeNull()
  const input = open()
  fireEvent.change(input, { target: { value: '驱动' } })
  const selected = screen.getByRole('option', { selected: true })
  expect(selected).toHaveTextContent('南向驱动')
  expect(input).toHaveAttribute('aria-activedescendant', selected.id)
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
  fireEvent.compositionStart(input)
  for (const key of ['ArrowDown', 'ArrowUp', 'Enter', 'Escape']) fireEvent.keyDown(input, { key })
  fireEvent.keyDown(input, { key: 'k', metaKey: true })
  fireEvent.compositionEnd(input)
  fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })
  fireEvent.keyDown(input, { key: 'Enter', repeat: true })
  expect(screen.getByRole('option', { selected: true })).toBe(selected)
  expect(screen.getByTestId('path')).toHaveTextContent('/corec/a/monitor/tags')
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(screen.getByTestId('path')).toHaveTextContent('/corec/a/admin/drivers')
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('wraps selection, handles no matches, then opens only the selected detail', () => {
  const input = open()
  fireEvent.change(input, { target: { value: 'missing' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(screen.getByRole('status')).toHaveTextContent(i18n.t('command.empty'))
  expect(input).not.toHaveAttribute('aria-activedescendant')
  fireEvent.change(input, { target: { value: '' } })
  fireEvent.keyDown(input, { key: 'ArrowUp' })
  expect(screen.getByRole('option', { selected: true })).toHaveTextContent('upstream')
  fireEvent.keyDown(input, { key: 'ArrowUp' })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(screen.getByTestId('path')).toHaveTextContent('/corec/a/admin/drivers/PLC%2FA')
})

it('returns focus to the opener on ordinary Escape', async () => {
  const trigger = screen.getByRole('button', { name: 'Open' })
  trigger.focus()
  const input = open()
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  await waitFor(() => expect(trigger).toHaveFocus())
})
