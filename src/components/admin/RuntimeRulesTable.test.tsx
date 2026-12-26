import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { RuntimeRulesTable } from '@/components/admin/RuntimeRulesTable'
import i18n from '@/i18n'
import type { RuleStat } from '@/types/models'

const rule: RuleStat = {
  index: 0,
  name: 'west',
  type: 'simple',
  match: 'ALL',
  action: 'forward',
  target: 'mqtt',
  targets: null,
  priority: 10,
  continue: false,
  disabled: true,
  hit_count: 4,
  hit_at: '0001-01-01T00:00:00Z',
  miss_count: 0,
  miss_at: '0001-01-01T00:00:00Z',
  eval_errors: 0,
  eval_at: '0001-01-01T00:00:00Z',
}

beforeAll(async () => {
  await i18n.changeLanguage('en')
})

afterEach(cleanup)

it('shows disabled state without fading active controls and distinguishes pending toggles and missing drafts', () => {
  const onToggle = vi.fn()
  const onTest = vi.fn()
  const onEdit = vi.fn()
  render(
    <RuntimeRulesTable
      rules={[rule, { ...rule, index: 1, name: 'east', disabled: false }]}
      sortDesc={false}
      onToggleSort={vi.fn()}
      togglingNames={new Set(['east'])}
      onToggle={onToggle}
      onTest={onTest}
      onEdit={onEdit}
      canEdit={(item) => item.name === 'west'}
    />,
  )
  const table = within(screen.getByRole('table', { name: 'Runtime Rules' }))
  const disabled = table.getByRole('row', { name: /west/ })
  expect(disabled).not.toHaveClass('opacity-50')
  const west = within(disabled)
  expect(west.getByText('Disabled')).toBeVisible()
  const toggle = west.getByRole('switch', { name: 'west · Enabled', checked: false })
  expect(toggle).toBeEnabled()
  fireEvent.click(toggle)
  expect(onToggle).toHaveBeenCalledWith('west', true)
  const test = west.getByRole('button', { name: 'Test' })
  expect(test).toHaveAccessibleDescription('west')
  fireEvent.click(test)
  expect(onTest).toHaveBeenCalledWith(rule)
  fireEvent.click(west.getByRole('button', { name: 'Edit' }))
  expect(onEdit).toHaveBeenCalledWith(rule)

  const east = within(table.getByRole('row', { name: /east/ }))
  expect(east.getByText('Enabled')).toBeVisible()
  expect(east.getByRole('switch', { name: 'east · Enabled', checked: true })).toBeDisabled()
  const edit = east.getByRole('button', { name: 'Edit' })
  expect(edit).toBeDisabled()
  expect(edit).toHaveAccessibleDescription(`east ${i18n.t('ruleFlow.missingDraft')}`)
})
