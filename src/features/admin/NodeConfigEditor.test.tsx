import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, expect, it } from 'vitest'
import { NodeConfigEditor } from '@/features/admin/NodeConfigEditor'
import i18n from '@/i18n'
import { useConfigStore } from '@/stores/configStore'

const t = (key: string) => i18n.t(`nodeConfig.${key}`)

beforeAll(async () => {
  await i18n.changeLanguage('en')
})

afterEach(() => {
  cleanup()
  useConfigStore.getState().reset()
})

it('links only current instructions to the node fields and names each role separately from its description', () => {
  useConfigStore.getState().seedFromServer('node: {}')
  render(<NodeConfigEditor />)
  const node = screen.getByLabelText(t('nodeId'))
  expect(node).toHaveAccessibleDescription(
    `${t('nodeIdHelp')} ${t('autoDiscoveryDisabled')} ${t('autoDiscoveryDisabledDesc')}`,
  )
  expect(screen.queryByRole('radio')).toBeNull()
  fireEvent.change(node, { target: { value: 'west' } })
  expect(node).toHaveAccessibleDescription(t('nodeIdHelp'))
  expect(screen.getByRole('group', { name: t('role') })).toBeInTheDocument()
  for (const role of ['Collector', 'Relay', 'Aggregator', 'Sink']) {
    expect(screen.getByRole('radio', { name: role })).toHaveAccessibleDescription(
      t(`role${role}Desc`),
    )
  }
  expect(screen.queryByLabelText(t('subscribe'))).toBeNull()
  const prefix = screen.getByLabelText(t('topicPrefix'))
  fireEvent.change(prefix, { target: { value: 'plant' } })
  expect(prefix).toHaveAccessibleDescription(
    `${t('topicPrefixHelp')} ${t('topicPreview')} plant/west/data/{driver}/{tag}`,
  )
  fireEvent.click(screen.getByRole('radio', { name: 'Relay' }))
  expect(screen.getByLabelText(t('subscribe'))).toHaveAccessibleDescription(
    `${t('subscribeHelp')} ${t('subscribeEmpty')}`,
  )
  fireEvent.change(node, { target: { value: '' } })
  expect(screen.queryByLabelText(t('topicPrefix'))).toBeNull()
  expect(screen.queryByLabelText(t('subscribe'))).toBeNull()
})

it('does not add an upstream on IME confirmation and names the removal control by node', () => {
  useConfigStore.getState().seedFromServer('node: { id: west, role: relay }')
  render(<NodeConfigEditor />)
  const field = screen.getByLabelText(t('subscribe'))
  fireEvent.compositionStart(field)
  fireEvent.change(field, { target: { value: '上游' } })
  fireEvent.keyDown(field, { key: 'Enter' })
  fireEvent.compositionEnd(field)
  fireEvent.keyDown(field, { key: 'Enter', isComposing: true })
  fireEvent.keyDown(field, { key: 'Enter', keyCode: 229 })
  expect(useConfigStore.getState().workingConfig?.node?.subscribe).toBeUndefined()
  expect(field).toHaveValue('上游')
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(useConfigStore.getState().workingConfig?.node?.subscribe).toEqual(['上游'])
  expect(field).toHaveValue('')
  expect(field).toHaveAccessibleDescription(t('subscribeHelp'))
  const remove = screen.getByRole('button', { name: 'Delete 上游' })
  expect(remove).toHaveAccessibleDescription(t('subscribe'))
  fireEvent.click(remove)
  expect(useConfigStore.getState().workingConfig?.node?.subscribe).toBeUndefined()
  expect(field).toHaveAccessibleDescription(`${t('subscribeHelp')} ${t('subscribeEmpty')}`)
})

it('scopes labels, disclosure controls and radio groups to each editor and retains pending input on collapse', () => {
  useConfigStore.getState().seedFromServer('node: { id: west, role: sink }')
  const { container } = render(
    <>
      <NodeConfigEditor />
      <NodeConfigEditor />
    </>,
  )
  const ids = Array.from(container.querySelectorAll('[id]'), (node) => node.id)
  expect(new Set(ids).size).toBe(ids.length)
  const radios = screen.getAllByRole('radio', { name: 'Sink' })
  expect(radios[0].getAttribute('name')).not.toBe(radios[1].getAttribute('name'))
  const field = screen.getAllByLabelText(t('subscribe'))[0]
  fireEvent.change(field, { target: { value: 'pending' } })
  const collapse = screen.getAllByRole('button', { name: 'Collapse', expanded: true })[0]
  expect(document.getElementById(collapse.getAttribute('aria-controls')!)).toContainElement(field)
  fireEvent.click(collapse)
  expect(field).not.toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Expand', expanded: false }))
  expect(field).toHaveValue('pending')
  const add = screen.getAllByRole('button', { name: 'Add' })[0]
  expect(add).toHaveAccessibleDescription(t('subscribe'))
  fireEvent.click(add)
  expect(useConfigStore.getState().workingConfig?.node?.subscribe).toEqual(['pending'])
})
