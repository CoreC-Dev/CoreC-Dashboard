import { describe, expect, it } from 'vitest'
import { applyChanges, isSecretPath, validateChanges } from '@/lib/configPatch'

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
})
