import { beforeEach, describe, expect, it } from 'vitest'
import { applyProposalChanges } from '@/lib/configPatch'
import { useConfigStore } from '@/stores/configStore'
import type { ConfigProjection } from '@/types/api'
import type { ConfigProposal } from '@/types/configProposal'

const target = { kind: 'driver', name: 'plc1' } as const
const a = { name: 'A', type: 'float32', address: '1', interval: '1s' }
const b = { ...a, name: 'B', address: '2' }
const plc = { ...target, type: 'modbus', tags: [a, b], settings: { timeout: '5s' } }
const source: ConfigProjection = {
  schema_version: '1',
  scope: 'drivers',
  captured_at: 't',
  config_digest: 'same-server',
  redacted: [],
  drivers: [plc],
}
const change = {
  path: 'drivers[0].tags[0].interval',
  before: '1s',
  after: '2s',
  reason: 'sample',
  confidence: 'medium' as const,
}
const proposal: ConfigProposal = {
  target,
  config_digest: 'same-server',
  changes: [change],
  risks: [],
  unknowns: [],
}
const store = useConfigStore.getState

beforeEach(() => {
  store().reset()
  const yaml = `drivers:
  - name: other
    type: modbus
    tags: []
  - name: plc1
    type: modbus
    settings: { timeout: 5s, local: manual }
    tags:
      - {name: A, type: float32, address: "1", interval: 1s}
      - {name: B, type: float32, address: "2", interval: 1s}
`
  expect(store().seedFromServer(yaml, '"base"')).toBeNull()
  const driver = store().findDriver('plc1')!
  store().upsertDriver({
    ...driver,
    settings: { ...driver.settings, local: 'pending' },
    tags: driver.tags.toReversed(),
  })
})

describe('projection-bound working copy', () => {
  it('remaps the same-value tag by identity through scoped, current, saved and reordered draft arrays', () => {
    const current = {
      ...source,
      drivers: [
        { ...plc, name: 'other' },
        { ...plc, tags: [b, a] },
      ],
    }
    const outcome = store().stageProposal(proposal, target, { source, current })
    expect(outcome).toEqual({ applied: 1, skipped: [] })
    expect(store().findDriver('plc1')?.tags).toEqual([b, { ...a, interval: '2s' }])
    expect(store().findDriver('plc1')?.settings.local).toBe('pending')
    expect(store().savedConfig?.drivers?.[1]?.tags).toEqual([a, b])
    expect(store().workingETag).toBe('"base"')
  })

  it.each([
    [a, a],
    [b],
    [{ ...a, type: 'int16' }],
    [{ ...a, address: '2' }],
    [{ ...a, interval: '3s' }],
  ])('refuses missing, ambiguous or changed remote tags even on equal digest: %o', (...tags) => {
    const before = store()
    expect(
      store().stageProposal(proposal, target, {
        source,
        current: { ...source, drivers: [{ ...plc, tags }] },
      })?.applied,
    ).toBe(0)
    expect(store()).toBe(before)
  })

  it('refuses unbound, redacted, differently typed, duplicate and stale changes', () => {
    const current = { ...source, redacted: ['drivers[plc1].settings.timeout'] }
    const changes = [
      change,
      { ...change, path: 'drivers.plc1.tags.A.interval' },
      { ...change, path: 'drivers.plc1.settings.local', before: 'pending', after: 'overwrite' },
      { ...change, path: 'drivers.plc1.settings.timeout', before: '5s', after: '1s' },
      { ...change, after: 1 },
    ]
    const before = store()
    expect(
      store().stageProposal({ ...proposal, changes }, target, { source, current })?.skipped,
    ).toHaveLength(changes.length)
    expect(store().stageProposal(proposal, target)).toBeNull()
    expect(
      store().stageProposal(proposal, target, {
        source,
        current: { ...source, config_digest: 'v2' },
      }),
    ).toBeNull()
    expect(store()).toBe(before)
  })

  it('refuses a changed draft identity even when the old leaf still matches', () => {
    const driver = store().findDriver('plc1')!
    store().upsertDriver({ ...driver, tags: driver.tags.map((tag) => ({ ...tag, address: '7' })) })
    const before = store()
    expect(store().stageProposal(proposal, target, { source, current: source })?.applied).toBe(0)
    expect(store()).toBe(before)
  })

  it('resolves every nested list independently and rejects anonymous and primitive lists', () => {
    const pair = [
      { id: 'first', channels: [a, b] },
      { id: 'second', channels: [b, a] },
    ]
    const group = (items: unknown[]) => ({ drivers: [{ name: 'plc1', settings: { items } }] })
    const original = group(pair)
    const working = group(
      pair.toReversed().map((item) => ({ ...item, channels: item.channels.toReversed() })),
    )
    const edit = { ...change, path: 'drivers.plc1.settings.items[0].channels[1].interval' }
    const result = applyProposalChanges(working, target, [edit], {
      source: original,
      current: working,
      saved: original,
    })
    expect(result.config).toEqual(
      group([
        working.drivers[0].settings.items[0],
        { id: 'first', channels: [{ ...b, interval: '2s' }, a] },
      ]),
    )
    for (const [item, path] of [
      [{ interval: '1s' }, 'items[0].interval'],
      ['1s', 'items[0]'],
    ] as const) {
      const noId = group([item])
      const patch = applyProposalChanges(
        noId,
        target,
        [{ ...change, path: `drivers.plc1.settings.${path}` }],
        { source: noId, current: noId, saved: noId },
      )
      expect(patch.outcomes[0].applied).toBe(false)
    }
  })
})
