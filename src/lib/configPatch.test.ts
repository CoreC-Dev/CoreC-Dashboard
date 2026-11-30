import { describe, expect, it } from 'vitest'
import {
  applyChanges,
  applyProposalChanges,
  isSecretPath,
  validateChanges,
} from '@/lib/configPatch'

const base = {
  drivers: {
    plc1: { type: 'modbus', settings: { timeout: '5s' }, tags: [{ name: 'temp', address: '1' }] },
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

describe('validateChanges', () => {
  it('separates writable changes from refused ones', () => {
    const { writable, refused } = validateChanges([
      { path: 'drivers.plc1.settings.timeout' },
      { path: 'drivers.plc1.settings.password' },
    ])
    expect(writable).toHaveLength(1)
    expect(refused).toHaveLength(1)
  })
})

describe('applyChanges', () => {
  it('applies a nested path to a copy without touching the input', () => {
    const { config, outcomes } = applyChanges(base, [
      { path: 'drivers.plc1.settings.timeout', after: '10s' },
    ])

    expect(outcomes).toEqual([{ path: 'drivers.plc1.settings.timeout', applied: true }])
    expect((config as typeof base).drivers.plc1.settings.timeout).toBe('10s')
    // The working copy passed in must not be mutated.
    expect(base.drivers.plc1.settings.timeout).toBe('5s')
  })

  it('supports array indices in a path', () => {
    const { config, outcomes } = applyChanges(base, [
      { path: 'drivers.plc1.tags[0].address', after: '40001' },
    ])
    expect(outcomes[0].applied).toBe(true)
    expect((config as typeof base).drivers.plc1.tags[0].address).toBe('40001')
  })

  it('skips a change whose parent does not exist', () => {
    const { outcomes } = applyChanges(base, [
      { path: 'drivers.ghost.settings.timeout', after: '1s' },
    ])
    expect(outcomes[0].applied).toBe(false)
    expect(outcomes[0].why).toContain('parent path')
  })

  it('refuses a secret path and says why', () => {
    const { config, outcomes } = applyChanges(base, [
      { path: 'drivers.plc1.settings.password', after: 'hunter2' },
    ])
    expect(outcomes[0].applied).toBe(false)
    expect(outcomes[0].why).toContain('secret path')
    expect(JSON.stringify(config)).not.toContain('hunter2')
  })

  it('rejects prototype paths and never creates missing fields', () => {
    const { config, outcomes } = applyChanges(base, [
      { path: 'drivers.plc1.settings.__proto__.polluted', after: true },
      { path: 'drivers.plc1.settings.newField', after: true },
    ])
    expect(outcomes.every((outcome) => !outcome.applied)).toBe(true)
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined()
    expect(JSON.stringify(config)).not.toContain('polluted')
  })

  it('binds changes to the declared target and matching before-value', () => {
    const { config, outcomes } = applyProposalChanges(base, { kind: 'driver', name: 'plc1' }, [
      { path: 'drivers.plc1.settings.timeout', before: '5s', after: '10s' },
      { path: 'drivers.plc1.settings.timeout', before: '5s', after: '20s' },
      { path: 'transports.mqtt.settings.timeout', before: '5s', after: '1s' },
    ])
    expect(outcomes.map((outcome) => outcome.applied)).toEqual([true, false, false])
    expect((config as typeof base).drivers.plc1.settings.timeout).toBe('10s')
  })

  it('resolves a target by name when the working config uses arrays', () => {
    const arrayConfig = { drivers: [{ name: 'plc1', settings: { timeout: '5s' } }] }
    const { config, outcomes } = applyProposalChanges(
      arrayConfig,
      { kind: 'driver', name: 'plc1' },
      [{ path: 'drivers.0.settings.timeout', before: '5s', after: '10s' }],
    )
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
