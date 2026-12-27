import { describe, expect, it } from 'vitest'
import { applyProposalChanges as applyBoundChanges, isSecretPath } from '@/lib/configPatch'

function applyProposalChanges(
  root: unknown,
  target: Parameters<typeof applyBoundChanges>[1],
  changes: Parameters<typeof applyBoundChanges>[2],
) {
  return applyBoundChanges(root, target, changes, { source: root, current: root, saved: root })
}

const target = { kind: 'driver', name: 'plc1' } as const

const base = {
  drivers: {
    plc1: {
      type: 'modbus',
      settings: { timeout: '5s' },
      tags: [{ name: 'temp', type: 'float32', address: '1' }],
    },
  },
}

describe('isSecretPath', () => {
  it('flags credential-bearing paths', () => {
    for (const path of [
      'drivers.plc1.settings.password',
      'global.api.secret',
      'transports.mqtt1.settings.token',
      'drivers.plc1.settings.auth.header',
      'drivers.plc1.settings.apiKey',
    ]) {
      expect(isSecretPath(path), path).toBe(true)
    }
  })

  it('does not flag ordinary fields', () => {
    for (const path of ['drivers.plc1.settings.timeout', 'drivers.plc1.tags[0].address']) {
      expect(isSecretPath(path), path).toBe(false)
    }
  })
})

describe('applyProposalChanges', () => {
  it('reports refused and writable changes in proposal order', () => {
    const { outcomes } = applyProposalChanges(base, target, [
      { path: 'drivers.plc1.settings.password', before: null, after: 'example' },
      { path: 'drivers.plc1.settings.timeout', before: '5s', after: '6s' },
    ])
    expect(outcomes.map((outcome) => outcome.applied)).toEqual([false, true])
  })

  it('applies a nested path to a copy without touching the input', () => {
    const { config, outcomes } = applyProposalChanges(base, target, [
      { path: 'drivers.plc1.settings.timeout', before: '5s', after: '10s' },
    ])

    expect(outcomes).toEqual([{ path: 'drivers.plc1.settings.timeout', applied: true }])
    expect((config as typeof base).drivers.plc1.settings.timeout).toBe('10s')
    // The working copy passed in must not be mutated.
    expect(base.drivers.plc1.settings.timeout).toBe('5s')
  })

  it('supports array indices in a path', () => {
    const { config, outcomes } = applyProposalChanges(base, target, [
      { path: 'drivers.plc1.tags[0].address', before: '1', after: '40001' },
    ])
    expect(outcomes[0].applied).toBe(true)
    expect((config as typeof base).drivers.plc1.tags[0].address).toBe('40001')
    expect(base.drivers.plc1.tags[0].address).toBe('1')
  })

  it('skips a change whose parent does not exist', () => {
    const { config, outcomes } = applyProposalChanges(base, { kind: 'driver', name: 'ghost' }, [
      { path: 'drivers.ghost.settings.timeout', before: '5s', after: '1s' },
    ])
    expect(outcomes[0].applied).toBe(false)
    expect(outcomes[0].why).toContain('does not exist')
    expect(config).toEqual(base)
  })

  it('refuses a secret path even when its before-value matches', () => {
    const root = { drivers: { plc1: { settings: { password: 'saved' } } } }
    const { config, outcomes } = applyProposalChanges(root, target, [
      { path: 'drivers.plc1.settings.password', before: 'saved', after: 'hunter2' },
    ])
    expect(outcomes[0].applied).toBe(false)
    expect(outcomes[0].why).toContain('secret path')
    expect(config).toEqual(root)
  })

  it('rejects prototype paths and never creates missing fields', () => {
    const { config, outcomes } = applyProposalChanges(base, target, [
      { path: 'drivers.plc1.settings.__proto__.polluted', before: null, after: true },
      { path: 'drivers.plc1.settings.newField', before: false, after: true },
    ])
    expect(outcomes.map((outcome) => outcome.applied)).toEqual([false, false])
    expect(outcomes[1].why).toContain('does not exist')
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined()
    expect(config).toEqual(base)
  })

  it('requires a scalar before-value and distinguishes signed zeros', () => {
    const root = { drivers: { plc1: { settings: { offset: -0 } } } }
    const path = 'drivers.plc1.settings.offset'
    const { config, outcomes } = applyProposalChanges(root, target, [
      { path, after: 1 },
      { path, before: 0, after: 2 },
      { path, before: -0, after: 3 },
    ])
    expect(outcomes.map((outcome) => outcome.applied)).toEqual([false, false, true])
    expect(outcomes[0].why).toContain('scalar')
    expect(outcomes[1].why).toContain('changed')
    expect((config as typeof root).drivers.plc1.settings.offset).toBe(3)
  })

  it('binds changes to the declared target and matching before-value', () => {
    const { config, outcomes } = applyProposalChanges(base, target, [
      { path: 'drivers.plc1.settings.timeout', before: '5s', after: '10s' },
      { path: 'drivers.plc1.settings.timeout', before: '5s', after: '20s' },
      { path: 'transports.mqtt.settings.timeout', before: '5s', after: '1s' },
    ])
    expect(outcomes.map((outcome) => outcome.applied)).toEqual([false, false, false])
    expect(outcomes[2].why).toContain('outside the proposal target')
    expect(config).toEqual(base)
  })

  it('resolves a target by name when the working config uses arrays', () => {
    const arrayConfig = { drivers: [{ name: 'plc1', settings: { timeout: '5s' } }] }
    const { config, outcomes } = applyProposalChanges(arrayConfig, target, [
      { path: 'drivers.0.settings.timeout', before: '5s', after: '10s' },
    ])
    expect(outcomes[0].applied).toBe(true)
    expect((config as typeof arrayConfig).drivers[0].settings.timeout).toBe('10s')
  })

  it('rejects object replacements that could overwrite nested credentials or headers', () => {
    const protectedConfig = {
      drivers: [{ name: 'sample', settings: { timeout: 1 } }],
      global: { api: { secret: 'saved-secret', timeout: 3 } },
      transports: [{ name: 'mqtt', settings: { headers: { Authorization: 'saved-header' } } }],
    }
    const driverResult = applyProposalChanges(protectedConfig, { kind: 'driver', name: 'sample' }, [
      {
        path: 'drivers.sample.settings',
        before: { timeout: 1 },
        after: { timeout: 2, password: 'fixture-secret' },
      },
    ])
    const globalResult = applyProposalChanges(protectedConfig, { kind: 'global', name: 'global' }, [
      {
        path: 'global.api',
        before: { secret: 'saved-secret', timeout: 3 },
        after: { timeout: 4 },
      },
    ])
    const headersResult = applyProposalChanges(
      protectedConfig,
      { kind: 'transport', name: 'mqtt' },
      [
        {
          path: 'transports.mqtt.settings.headers',
          before: { Authorization: 'saved-header' },
          after: { Authorization: 'fixture-header' },
        },
      ],
    )

    expect(driverResult.outcomes[0].applied).toBe(false)
    expect(globalResult.outcomes[0].applied).toBe(false)
    expect(headersResult.outcomes[0].applied).toBe(false)
    expect(driverResult.config).toEqual(protectedConfig)
    expect(globalResult.config).toEqual(protectedConfig)
    expect(headersResult.config).toEqual(protectedConfig)
    expect(JSON.stringify(driverResult.config)).not.toContain('fixture-secret')
    expect(JSON.stringify(headersResult.config)).not.toContain('fixture-header')
  })
})
