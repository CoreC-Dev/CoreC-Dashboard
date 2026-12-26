import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { setActiveConnection } from '@/api/activeConnection'
import { Toaster } from '@/components/layout/Toaster'
import i18n from '@/i18n'
import { useConnectionStore } from '@/stores/connectionStore'
import { pushToast, useToastStore } from '@/stores/toastStore'

beforeAll(async () => {
  await i18n.changeLanguage('en')
})

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  cleanup()
  useToastStore.setState({ toasts: [] })
  setActiveConnection(null)
  useConnectionStore.getState().setConnected(false)
  vi.useRealTimers()
})

function mockExit(node: HTMLElement) {
  let finish!: () => void
  const finished = new Promise<void>((resolve) => {
    finish = resolve
  })
  Object.assign(node, {
    getAnimations: () => [{ animationName: 'toast-out', playState: 'running', finished }],
  })
  return finish
}

describe('Toaster', () => {
  it('announces errors immediately, keeps focus and expires each row on its own deadline', () => {
    const view = (
      <>
        <input aria-label="Draft" />
        <Toaster />
      </>
    )
    render(view)
    const draft = screen.getByRole('textbox')
    draft.focus()
    act(() => {
      pushToast({ kind: 'info', title: 'Checking' })
      pushToast({ kind: 'error', title: 'Failed', description: 'Busy' })
    })
    const error = screen.getByRole('alert')
    expect(error).toHaveTextContent('Busy')
    expect(error).toHaveClass('toast-motion')
    expect(error).toHaveAttribute('data-state', 'open')
    expect(screen.getByRole('status')).toHaveTextContent('Checking')
    expect(draft).toHaveFocus()
    act(() => vi.advanceTimersByTime(3999))
    expect(screen.getByRole('status')).toBeInTheDocument()
    act(() => vi.advanceTimersByTime(1))
    expect(screen.queryByText('Checking')).toBeNull()
    expect(screen.getByRole('alert')).toBe(error)
    act(() => vi.advanceTimersByTime(3999))
    expect(error).toBeInTheDocument()
    act(() => vi.advanceTimersByTime(1))
    expect(error).not.toBeInTheDocument()
    expect(draft).toHaveFocus()
  })

  it('removes dismissed and expired items from the queue before their independent exits finish', async () => {
    pushToast({ kind: 'success', title: 'Saved' })
    pushToast({ kind: 'error', title: 'Error' })
    render(<Toaster />)
    const saved = screen.getByRole('status')
    const error = screen.getByRole('alert')
    const finishSaved = mockExit(saved)
    const finishError = mockExit(error)
    const close = within(error).getByRole('button', { name: 'Close' })
    fireEvent.click(close)
    expect(useToastStore.getState().toasts.map((item) => item.title)).toEqual(['Saved'])
    expect(error).toHaveAttribute('data-state', 'closed')
    expect(error).toHaveAttribute('inert')
    expect(close).toBeDisabled()
    expect(screen.queryByRole('alert')).toBeNull()
    act(() => vi.advanceTimersByTime(4000))
    expect(useToastStore.getState().toasts).toHaveLength(0)
    expect(saved).toHaveAttribute('data-state', 'closed')
    expect(screen.queryByRole('button')).toBeNull()
    await act(async () => finishSaved())
    expect(saved).not.toBeInTheDocument()
    expect(error).toBeInTheDocument()
    await act(async () => finishError())
    expect(error).not.toBeInTheDocument()
  })

  it('prioritizes new arrivals over old exits without replaying surviving rows or exceeding three', async () => {
    const id = pushToast({ kind: 'success', title: 'Applied' })
    pushToast({ kind: 'error', title: 'Keep' })
    pushToast({ kind: 'info', title: 'Checking' })
    const { container } = render(<Toaster />)
    const old = screen.getAllByRole('status')[0]
    const finish = mockExit(old)
    const error = screen.getByRole('alert')
    const close = within(error).getByRole('button')
    close.focus()
    act(() => useToastStore.getState().dismiss(id))
    expect(old).toHaveAttribute('data-state', 'closed')
    act(() => {
      pushToast({ kind: 'success', title: 'Applied' })
    })
    expect(old).not.toBeInTheDocument()
    expect(container.querySelectorAll('.toast-motion')).toHaveLength(3)
    expect(screen.getByRole('alert')).toBe(error)
    expect(close).toHaveFocus()
    await act(async () => finish())
    expect(screen.getByText('Applied')).toBeVisible()
    expect(useToastStore.getState().toasts).toHaveLength(3)
  })

  it('drops both live and exiting feedback at the station boundary', async () => {
    setActiveConnection({ instanceId: 'a', baseUrl: 'http://a', secret: '' })
    useConnectionStore.getState().setConnected(true)
    pushToast({ kind: 'success', title: 'Saved at A' })
    pushToast({ kind: 'error', title: 'Failed at A' })
    render(<Toaster />)
    const exiting = screen.getByRole('status')
    const finish = mockExit(exiting)
    fireEvent.click(within(exiting).getByRole('button'))
    expect(exiting).toBeInTheDocument()
    const live = screen.getByRole('alert')
    mockExit(live)
    act(() => {
      setActiveConnection(null)
      useConnectionStore.getState().setConnected(false)
    })
    expect(exiting).not.toBeInTheDocument()
    expect(live).not.toBeInTheDocument()
    expect(useToastStore.getState().toasts).toHaveLength(0)
    act(() => {
      setActiveConnection({ instanceId: 'b', baseUrl: 'http://b', secret: '' })
      useConnectionStore.getState().setConnected(true)
      pushToast({ kind: 'info', title: 'Checking B' })
    })
    await act(async () => finish())
    expect(screen.getByRole('status')).toHaveTextContent('Checking B')
    expect(screen.getByRole('button')).toBeEnabled()
  })
})
