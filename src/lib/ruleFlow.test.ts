import { describe, expect, it, vi } from 'vitest'
import { CONFIG_TEMPLATES } from '@/lib/configTemplates'
import { parseConfigYaml } from '@/lib/configYaml'
import { previewRuleFlow } from '@/lib/ruleFlow'
import type { PreviewDataPointInput } from '@/types/api'
import type { CoreCConfig, RuleConfig } from '@/types/config'

const point = {
  driver: 'plc-s7',
  tag: 'temp_celsius',
  value: 20,
  quality: 0,
  type: 'float32',
  timestamp: '2025-01-02T03:04:05Z',
} as const
const hit = async () => ({ outcome: 'evaluated', matched: true }) as const
const transform: RuleConfig = {
  name: 'convert',
  match: 'ALL',
  action: 'transform',
  transform: { expression: '-(value - 1) / 2 + 1e1', 'tag-rename': 'renamed' },
}
const send: RuleConfig = { name: 'send', match: 'ALL', action: 'forward', target: 'mqtt' }
const config: CoreCConfig = {
  transports: [
    { name: 'mqtt', type: 'mqtt', settings: {}, fallback: 'backup' },
    { name: 'backup', type: 'http', settings: {} },
  ],
}

describe('ordered rule flow', () => {
  it.each([
    ['temp_celsius', 'temp_fahrenheit', 68],
    ['pressure_bar', 'pressure_bar', 20],
  ] as const)('routes S7 %s once', async (tag, output, value) => {
    const s7 = parseConfigYaml(CONFIG_TEMPLATES.find((t) => t.id === 's7-mqtt-transform')!.yaml)
    const check = vi.fn(
      async (match: string, sample: PreviewDataPointInput) =>
        ({
          outcome: 'evaluated',
          matched:
            match === 'ALL' || (match === "tag == 'temp_celsius'" && sample.tag === 'temp_celsius'),
        }) as const,
    )
    const original = { ...point, tag }
    const flow = await previewRuleFlow(s7, original, check)
    expect(check.mock.calls).toEqual([
      ["tag == 'temp_celsius'", original],
      ['ALL', original],
    ])
    expect(flow.steps[0].status).toBe(tag === 'temp_celsius' ? 'hit' : 'miss')
    expect(flow.steps[1]).toMatchObject({
      status: 'hit',
      output: { tag: output, value },
      stop: true,
    })
    expect(flow.recipients).toEqual(['cloud-mqtt'])
  })
  it('uses configured order on priority ties and the original point for all matches', async () => {
    const check = vi.fn(async (_match: string, _sample: PreviewDataPointInput) => hit())
    const flow = await previewRuleFlow(
      {
        ...config,
        rules: [
          { ...send, priority: 50 },
          { ...send, name: 'off' },
          { ...transform, continue: true, target: 'mqtt' },
          {
            ...send,
            name: 'alert',
            match: 'value > 19',
            action: 'alert',
            target: 'ignored',
            targets: ['backup', 'missing'],
          },
        ],
      },
      point,
      check,
      new Set(['off']),
    )
    expect(flow.steps.map((s) => s.status)).toEqual(['disabled', 'hit', 'hit', 'skipped'])
    expect(flow.steps[1]).toMatchObject({
      transform: 'applied',
      output: { tag: 'renamed', value: 0.5 },
      targets: [{ name: 'mqtt', fallback: 'backup' }],
    })
    expect(flow.steps[2]).toMatchObject({
      output: { tag: 'renamed', value: 0.5 },
      targets: [{ name: 'backup' }, { name: 'missing', missing: true }],
    })
    expect(check.mock.calls).toEqual([
      ['ALL', point],
      ['value > 19', point],
    ])
    expect(flow.recipients).toEqual(['mqtt', 'backup'])
  })
  it('shows a terminal transform or drop with zero outlets without silently continuing', async () => {
    for (const first of [transform, { ...send, name: 'discard', action: 'drop', continue: true }]) {
      const flow = await previewRuleFlow({ ...config, rules: [first, send] }, point, hit)
      expect(flow.steps.map((s) => s.status)).toEqual(['hit', 'skipped'])
      expect(flow.recipients).toEqual([])
      expect(flow.complete).toBe(true)
    }
  })
  it('uses quality policy before matching, skips non-numeric transforms, and reports unknown arithmetic', async () => {
    const run = (policy: string) =>
      previewRuleFlow(
        { ...config, rules: [transform], global: { engine: { 'on-bad-quality': policy } } },
        { ...point, quality: 1 },
        hit,
      )
    expect((await run('drop')).steps[0].status).toBe('skipped')
    expect((await run('mark-and-publish')).steps[0]).toMatchObject({
      output: { value: null, tag: 'temp_celsius' },
      transform: 'unchanged',
    })
    for (const expression of ['value / 0', 'value ** 2', 'value 1', '(', 'x', '1'.repeat(2050)]) {
      const result = await previewRuleFlow(
        { rules: [{ ...transform, transform: { expression } }] },
        point,
        hit,
      )
      expect(result.steps[0].transform).toBe('uncertain')
    }
  })
  it('resolves group filters, reuses identical matches, and treats missing or external rules as uncertain', async () => {
    const rules = [
      { ...send, match: 'SUB-RULE:g', continue: true },
      { ...send, name: 'again', match: 'SUB-RULE:g' },
    ]
    const evaluate = vi.fn(hit)
    const result = await previewRuleFlow(
      { ...config, rules, 'rule-groups': { g: [{ ...send, target: undefined }] } },
      point,
      evaluate,
    )
    expect(result.recipients).toEqual(['mqtt', 'mqtt'])
    expect(evaluate).toHaveBeenCalledTimes(1)
    for (const match of ['SUB-RULE:missing', 'SUB-RULE:g', 'RULE-SET:file']) {
      const bad = await previewRuleFlow(
        { ...config, rules: [{ ...send, match }, send], 'rule-groups': { g: rules } },
        point,
        hit,
      )
      expect(bad.complete).toBe(false)
      expect(bad.steps.map((s) => s.status)).toEqual(['unknown', 'skipped'])
    }
    const bad = await previewRuleFlow({ rules: [send] }, point, async () => ({
      outcome: 'error',
      status: 400,
      error: 'bad expression',
    }))
    expect(bad.steps[0]).toMatchObject({ status: 'unknown', detail: 'bad expression' })
  })
})
