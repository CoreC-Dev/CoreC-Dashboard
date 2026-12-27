import { beforeEach, describe, expect, it } from 'vitest'
import { useConfigStore } from '@/stores/configStore'
import type { ConfigProposal } from '@/types/configProposal'

const source = {
  schema_version: '1',
  scope: 'drivers',
  captured_at: 't',
  config_digest: 'sha256:x',
  redacted: [],
  drivers: [{ name: 'plc1', type: 'modbus', settings: { timeout: '5s' } }],
}
const proof = { source, current: source }

function proposal(path: string, after: unknown): ConfigProposal {
  return {
    config_digest: 'sha256:x',
    target: { kind: 'driver', name: 'plc1' },
    changes: [
      {
        path,
        before: path.endsWith('timeout') ? '5s' : undefined,
        after,
        reason: 'r',
        confidence: 'high',
      },
    ],
    unknowns: [],
    risks: [],
  }
}

beforeEach(() => {
  useConfigStore.getState().reset()
  const yaml = `
drivers:
  - name: plc1
    type: modbus
    settings: { timeout: 5s }
    tags: []
transports: []
rules: []
`
  expect(useConfigStore.getState().seedFromServer(yaml, '"base"')).toBeNull()
})

describe('configStore.stageProposal', () => {
  it('applies a field change to the working copy and marks it dirty', () => {
    const result = useConfigStore.getState().stageProposal(
      proposal('drivers.0.settings.timeout', '10s'),
      {
        kind: 'driver',
        name: 'plc1',
      },
      proof,
    )

    expect(result?.applied).toBe(1)
    const state = useConfigStore.getState()
    expect(state.workingConfig?.drivers?.[0]?.settings).toMatchObject({ timeout: '10s' })
    expect(state.savedConfig?.drivers?.[0]?.settings).toMatchObject({ timeout: '5s' })
    expect(state.workingETag).toBe('"base"')
    expect(state.savedETag).toBe('"base"')
    expect(state.dirty).toBe(true)
  })

  it('refuses a secret path without touching either snapshot', () => {
    const before = useConfigStore.getState()
    const result = useConfigStore.getState().stageProposal(
      proposal('drivers.0.settings.password', 'hunter2'),
      {
        kind: 'driver',
        name: 'plc1',
      },
      proof,
    )

    expect(result?.applied).toBe(0)
    expect(result?.skipped).toHaveLength(1)
    expect(result?.skipped[0].why).toContain('secret path')
    const state = useConfigStore.getState()
    expect(state).toBe(before)
    expect(JSON.stringify(state.workingConfig)).not.toContain('hunter2')
    expect(state.dirty).toBe(false)
  })

  it('rejects a proposal that does not match its schema', () => {
    const bad = { config_digest: 'x' } as unknown as ConfigProposal
    expect(
      useConfigStore.getState().stageProposal(bad, { kind: 'driver', name: 'plc1' }, proof),
    ).toBeNull()
  })

  it('refuses a proposal redirected to a different requested entity', () => {
    const result = useConfigStore.getState().stageProposal(
      proposal('drivers.0.settings.timeout', '10s'),
      {
        kind: 'driver',
        name: 'other',
      },
      proof,
    )
    expect(result).toBeNull()
    expect(useConfigStore.getState().dirty).toBe(false)
  })
})
