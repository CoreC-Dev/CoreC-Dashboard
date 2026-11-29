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

  it('follows a transport fallback chain to the receiving transport', () => {
    const impact = computeImpact(projection, proposal(['transports.mqtt2.settings.batch-size']))
    expect(impact).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: 'transport', name: 'mqtt1' })]),
    )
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
