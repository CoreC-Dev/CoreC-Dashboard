import { describe, expect, it } from 'vitest'
import { computeImpact } from '@/lib/configImpact'
import type { ConfigProjection } from '@/types/api'
import type { ConfigProposal } from '@/types/configProposal'

const projection: ConfigProjection = {
  schema_version: '1',
  captured_at: 't',
  config_digest: 'sha256:x',
  scope: 'all',
  redacted: [],
  drivers: [
    { name: 'plc1', type: 'modbus', tags: [{ name: 'temp', address: '1' }] },
    { name: 'plc2', type: 'opcua', tags: [{ name: 'level', address: 'ns=2' }] },
  ],
  transports: [
    { name: 'mqtt1', type: 'mqtt' },
    { name: 'mqtt2', type: 'mqtt', fallback: 'mqtt1' },
  ],
  rules: [
    { name: 'hot-temp', match: "tag == 'temp' && value > 90", action: 'alert' },
    { name: 'unrelated', match: "tag == 'level'", action: 'forward' },
  ],
}

function proposal(paths: string[]): ConfigProposal {
  return {
    config_digest: 'sha256:x',
    target: { kind: 'driver', name: 'plc1' },
    changes: paths.map((path) => ({
      path,
      after: 1,
      reason: 'r',
      confidence: 'medium' as const,
    })),
    unknowns: [],
    risks: [],
  }
}

describe('computeImpact', () => {
  it('lists the driver touched by the path', () => {
    const impact = computeImpact(projection, proposal(['drivers.plc1.settings.timeout']))
    expect(impact).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: 'driver', name: 'plc1' })]),
    )
  })

  it('finds rules that reference the tags of a changed driver', () => {
    const impact = computeImpact(projection, proposal(['drivers.plc1.tags[0].address']))
    expect(impact).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: 'rule', name: 'hot-temp' })]),
    )
    expect(impact.map((i) => i.name)).not.toContain('unrelated')
  })

  it('conservatively includes driver and tag matches when driver settings change', () => {
    const references = {
      ...projection,
      rules: [
        ...(projection.rules ?? []),
        { name: 'driver-match', match: "driver == 'plc1'", action: 'alert' },
      ],
    }
    const impact = computeImpact(references, proposal(['drivers.plc1.settings.timeout']))
    expect(impact).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'rule', name: 'hot-temp' }),
        expect.objectContaining({ kind: 'rule', name: 'driver-match' }),
      ]),
    )
    expect(impact.map((item) => item.name)).not.toContain('unrelated')
  })

  it('follows a transport fallback chain to the receiving transport', () => {
    const impact = computeImpact(projection, proposal(['transports.mqtt2.settings.batch-size']))
    expect(impact).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: 'transport', name: 'mqtt1' })]),
    )
  })

  it('resolves array-index paths to named entities and their dependents', () => {
    const driverImpact = computeImpact(projection, proposal(['drivers.0.tags[0].address']))
    expect(driverImpact).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'driver', name: 'plc1' }),
        expect.objectContaining({ kind: 'rule', name: 'hot-temp' }),
      ]),
    )
    expect(driverImpact.map((item) => item.name)).not.toContain('0')

    const transportImpact = computeImpact(
      projection,
      proposal(['transports.1.settings.batch-size']),
    )
    expect(transportImpact).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'transport', name: 'mqtt2' }),
        expect.objectContaining({ kind: 'transport', name: 'mqtt1' }),
      ]),
    )
  })

  it('resolves multi-digit and bracket indices while preferring numeric entity names', () => {
    const indexedDrivers = Array.from({ length: 13 }, (_, index) => ({
      name: `driver-${index}`,
      type: 'modbus',
      tags: [{ name: `tag-${index}`, address: String(index) }],
    }))
    const indexedProjection = { ...projection, drivers: indexedDrivers }

    const dotted = computeImpact(indexedProjection, proposal(['drivers.12.tags[0].address']))
    expect(dotted).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: 'driver', name: 'driver-12' })]),
    )
    expect(dotted.map((item) => item.name)).not.toContain('12')

    const bracketed = computeImpact(indexedProjection, proposal(['drivers[12].settings.timeout']))
    expect(bracketed).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: 'driver', name: 'driver-12' })]),
    )

    const numericNamedProjection = {
      ...projection,
      drivers: [
        { name: '12', type: 'modbus', tags: [{ name: 'numeric-tag' }] },
        ...(projection.drivers ?? []),
      ],
    }
    const numericNamed = computeImpact(
      numericNamedProjection,
      proposal(['drivers.12.settings.timeout']),
    )
    expect(numericNamed).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: 'driver', name: '12' })]),
    )
  })

  it('includes the full downstream fallback chain without looping', () => {
    const chainedProjection = {
      ...projection,
      transports: [
        { name: 'primary', type: 'mqtt', fallback: 'secondary' },
        { name: 'secondary', type: 'http', fallback: 'tertiary' },
        { name: 'tertiary', type: 'http', fallback: 'secondary' },
      ],
    }
    const impact = computeImpact(
      chainedProjection,
      proposal(['transports.primary.settings.endpoint']),
    )
    expect(impact).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'transport', name: 'primary' }),
        expect.objectContaining({ kind: 'transport', name: 'secondary' }),
        expect.objectContaining({ kind: 'transport', name: 'tertiary' }),
      ]),
    )
    expect(impact.filter((item) => item.kind === 'transport').map((item) => item.name)).toEqual([
      'primary',
      'secondary',
      'tertiary',
    ])
  })

  it('distinguishes plc10 from plc1, includes ALL and preserves chain reachability', () => {
    const impact = computeImpact(
      {
        ...projection,
        rules: [
          { name: 'wrong-line', match: 'driver == "plc10"', action: 'drop' },
          { name: 'all-lines', match: 'ALL', action: 'drop' },
          { name: 'blocked', match: 'ALL', action: 'forward', target: 'mqtt2' },
        ],
      },
      proposal(['drivers.plc1.tags[0].interval']),
    )
    expect(
      impact.filter((item) => item.kind === 'rule').map(({ name, relation }) => [name, relation]),
    ).toEqual([
      ['all-lines', 'required'],
      ['blocked', 'shadowed'],
    ])
  })

  it('returns a stable, duplicate-free list', () => {
    const impact = computeImpact(
      projection,
      proposal(['drivers.plc1.settings.timeout', 'drivers.plc1.settings.workers']),
    )
    const keys = impact.map((i) => `${i.kind}:${i.name}`)
    expect(new Set(keys).size).toBe(keys.length)
  })
})
