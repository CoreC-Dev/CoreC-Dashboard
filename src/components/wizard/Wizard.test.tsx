// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { WizardDialog } from '@/components/wizard/Wizard'
import i18n from '@/i18n'

beforeAll(async () => {
  await i18n.changeLanguage('en')
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function Form({ open = true, allowJumpBack = true, onFinish = vi.fn() }) {
  const [current, setCurrent] = useState(0)
  const [name, setName] = useState('')
  return (
    <WizardDialog
      open={open}
      dialogTitle="New driver"
      onOpenChange={() => {}}
      current={current}
      onNext={setCurrent}
      onPrevious={setCurrent}
      onFinish={onFinish}
      allowJumpBack={allowJumpBack}
      steps={[
        { id: 'type', title: 'Type', render: () => <p>Choose a type</p> },
        {
          id: 'connection',
          title: 'Connection',
          canProceed: () => name.length > 0,
          render: () => (
            <input aria-label="Name" value={name} onChange={(e) => setName(e.target.value)} />
          ),
        },
        { id: 'review', title: 'Review', render: () => <p>Confirm {name}</p> },
      ]}
    />
  )
}

function button(name: string | RegExp) {
  return screen.getByRole('button', { name })
}

describe('WizardDialog selection motion', () => {
  it('measures inside the portal at first render, glides on steps and starts still on reopen', () => {
    vi.spyOn(HTMLButtonElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLButtonElement,
    ) {
      return this.textContent?.includes('Connection')
        ? new DOMRect(88, 4, 108, 24)
        : new DOMRect(4, 4, 64, 24)
    })
    const { rerender } = render(<Form open={false} />)
    rerender(<Form />)
    const progress = button(/Connection/).parentElement
    const overlay = progress?.querySelector('span[aria-hidden]')
    expect(overlay).toHaveStyle({ transform: 'translate(4px, 4px)', width: '64px', opacity: '1' })
    expect(overlay).not.toHaveClass('selection-glide')
    expect(screen.getByText('Choose a type').parentElement).not.toHaveClass('step-enter')
    fireEvent.click(button('Next'))
    expect(overlay).toHaveStyle({ transform: 'translate(88px, 4px)', width: '108px' })
    expect(overlay).toHaveClass('selection-glide')
    expect(progress?.querySelectorAll('.selection-glide')).toHaveLength(1)
    expect(screen.getByRole('textbox').parentElement).toHaveAttribute('data-direction', 'next')
    rerender(<Form open={false} />)
    rerender(<Form />)
    expect(screen.getByRole('dialog').querySelector('.selection-glide, .step-enter')).toBeNull()
    expect(screen.getByRole('textbox').parentElement).not.toHaveAttribute('data-direction')
  })

  it('keeps focus and the draft during edits, gates Next and reverses on Back and a jump', () => {
    render(<Form />)
    fireEvent.click(button('Next'))
    const field = screen.getByRole('textbox')
    expect(field.parentElement).toHaveClass('step-enter')
    expect(button('Next')).toBeDisabled()
    field.focus()
    fireEvent.change(field, { target: { value: 'plc1' } })
    expect(field).toHaveFocus()
    expect(button('Next')).toBeEnabled()
    fireEvent.click(button('Next'))
    expect(screen.getByText('Confirm plc1').parentElement).toHaveAttribute('data-direction', 'next')
    fireEvent.click(button('Back'))
    expect(screen.getByRole('textbox')).toHaveValue('plc1')
    expect(screen.getByRole('textbox').parentElement).toHaveAttribute('data-direction', 'back')
    fireEvent.click(button('Next'))
    fireEvent.click(button(/Type/))
    const panel = screen.getByText('Choose a type').parentElement
    expect(panel).toHaveClass('step-enter')
    expect(panel).toHaveAttribute('data-direction', 'back')
    expect(screen.queryByText('Confirm plc1')).not.toBeInTheDocument()
  })

  it('reveals the active step within a narrow rail and only resets body scroll on navigation', () => {
    render(<Form />)
    const connection = button(/Connection/)
    const rail = connection.parentElement!
    const body = screen.getByText('Choose a type').parentElement!.parentElement!
    Object.defineProperty(rail, 'clientWidth', { value: 110 })
    Object.defineProperties(connection, {
      offsetLeft: { value: 90 },
      offsetWidth: { value: 98 },
    })
    Object.defineProperty(button(/Type/), 'offsetLeft', { value: 4 })
    body.scrollTop = 160
    fireEvent.click(button('Next'))
    expect(rail.scrollLeft).toBe(82)
    const nextBody = screen.getByRole('textbox').parentElement!.parentElement!
    expect(nextBody.scrollTop).toBe(0)
    nextBody.scrollTop = 30
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'plc1' } })
    expect(screen.getByRole('textbox').parentElement!.parentElement!.scrollTop).toBe(30)
    fireEvent.click(button('Back'))
    expect(rail.scrollLeft).toBe(0)
    expect(screen.getByText('Choose a type').parentElement!.parentElement!.scrollTop).toBe(0)
  })

  it('respects disabled jumps and invokes Finish without waiting for the entry animation', () => {
    const onFinish = vi.fn()
    render(<Form allowJumpBack={false} onFinish={onFinish} />)
    fireEvent.click(button('Next'))
    expect(button(/Type/)).toBeDisabled()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'plc2' } })
    fireEvent.click(button('Next'))
    fireEvent.click(button('Finish'))
    expect(onFinish).toHaveBeenCalledTimes(1)
  })
})
