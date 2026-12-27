import { describe, expect, it } from 'vitest'
import { boundaryCases } from '@/lib/ruleCaseSamples'
import { rulePreviewBatchResponseSchema, summarizeRulePreview } from '@/types/ruleCases'
import {
  parseRulePreviewJson,
  ruleExpressionSchema,
  rulePreviewBatchInputSchema,
  rulePreviewPointSchema,
} from '@/types/rulePreview'

function batch(raw: string) {
  return rulePreviewBatchInputSchema.parse(parseRulePreviewJson(raw))
}

describe('strict rule preview inputs', () => {
  it('preserves untrimmed expressions, optional points, false, metadata and legacy concrete type codes', () => {
    const match = `\n${'规'.repeat(5460)} x `
    expect(ruleExpressionSchema.parse(match)).toBe(match)
    const input = {
      match,
      cases: [
        { point: {} },
        { point: { tag: '🚦', quality: 1, value: null }, expected: false },
        {
          point: { type: 5, value: 255, metadata: { source: 'plc', value: '1' }, is_stale: false },
        },
        {
          point: { type: 'bytes', value: 'AAE=', timestamp: '2024-02-29T23:59:59.123456789-23:59' },
        },
        { point: { type: 0, value: false } },
        { point: { type: 12, value: '' } },
        { point: { type: 'int64', value: Number.MIN_SAFE_INTEGER } },
        { point: { type: 'uint64', value: Number.MAX_SAFE_INTEGER } },
        { point: { type: 'float64', value: 1e100 } },
        { point: { type: 'float32', value: 1.4e-45 } },
      ],
    }
    expect(batch(JSON.stringify(input))).toStrictEqual(input)
  })

  it.each([
    '{"point":{"value":0,"v\\u0061lue":1}}',
    '{"point":{"type":5,"value":1e0}}',
    '{"point":{"value":1.0,"type":"int8"}}',
    '{"point":{"value":-0,"type":"uint32"}}',
    '{"point":{"value":1,"type":1.0}}',
    '{"point":{"value":1,"quality":1e0}}',
    '{"point":{"value":1e-400}}',
    '{"point":{"value":1e400,"type":"float64"}}',
    '{"point":{"value":18446744073709551615,"type":"uint64"}}',
    '{"point":{"value":9007199254740993}}',
    '{"point":{"tag":"\\udc00"}}',
    '{"point":{"metadata":{"a":"ok","a":"no"}}}',
    '{"point":{},"expected":null}',
    '{"point":{},"name":"unknown"}',
    '{"point":null}',
    '{"Point":{}}',
  ])('rejects ambiguous, lossy, or malformed JSON case %s', (sample) => {
    expect(() => batch(`{"match":"x","cases":[${sample}]}`)).toThrow()
  })

  it.each([
    { type: 'int8', value: 128 },
    { type: 'int16', value: -32769 },
    { type: 'int32', value: -2147483649 },
    { type: 'uint8', value: -1 },
    { type: 'uint16', value: 65536 },
    { type: 'uint32', value: 4294967296 },
    { type: 'uint64', value: -1 },
    { type: 5, value: 256 },
    { type: 'float64', value: '3.14' },
    { type: 'bool', value: 'true' },
    { type: 'bytes', value: 'Zh==' },
    { type: 'bytes', value: 'Zg==\n' },
    { type: 'string' },
    { type: 'uint', value: 0 },
    { type: 13, value: 1 },
    { value: null, quality: 2 },
    { value: [1] },
    { type: null },
    { metadata: { k: 2 } },
    { is_stale: 1 },
    { timestamp: '2026-01-01T00:00Z' },
    { timestamp: '2026-01-01T00:00:00+24:00' },
    { timestamp: '2026-01-01T00:00:00.1234567891Z' },
    { Tag: 'x' },
  ])('rejects invalid concrete input %j', (point) => {
    expect(rulePreviewPointSchema.safeParse(point).success).toBe(false)
  })

  it('enforces strict envelopes, UTF-8 and batch limits', () => {
    const valid = { match: 'x', cases: Array(20).fill({ point: {} }) }
    expect(rulePreviewBatchInputSchema.safeParse(valid).success).toBe(true)
    for (const invalid of [
      { ...valid, Match: 'x' },
      { ...valid, match: ' 	\n' },
      { ...valid, match: '规'.repeat(5462) },
      { ...valid, cases: [] },
      { ...valid, cases: [...valid.cases, { point: {} }] },
      { ...valid, cases: [{ point: { tag: '规'.repeat(350000) } }] },
    ])
      expect(rulePreviewBatchInputSchema.safeParse(invalid).success).toBe(false)
  })
})

describe('boundary examples and verdicts', () => {
  it('enumerates deterministic thresholds and qualities without claiming expectations', () => {
    const match = 'device == "Line 5" && -0.5 < value && value <= 20'
    const cases = boundaryCases(match)
    expect(boundaryCases(match)).toEqual(cases)
    expect(cases.map(({ point }) => point.value)).toEqual([
      -0.6, -0.5, -0.4, 19, 20, 21, -0.5, -0.5,
    ])
    expect(cases.map(({ point }) => point.quality)).toEqual([0, 0, 0, 0, 0, 0, 1, 2])
    expect(
      cases.every(({ point, expected }) => point.device === 'Line 5' && expected === undefined),
    ).toBe(true)
    expect(boundaryCases('value != false').map(({ point }) => point.value)).toEqual([
      false,
      true,
      true,
      true,
    ])
    expect(rulePreviewBatchInputSchema.safeParse({ match, cases }).success).toBe(true)
  })

  it('counts evaluation failures, business mismatches, unset and passes separately, ignoring ok as a shortcut', () => {
    const results = [
      { index: 0, expected: true, matched: false, ok: false, error: 'bad operand' },
      { index: 1, expected: false, matched: true, ok: false },
      { index: 2, matched: true, ok: true },
      { index: 3, expected: false, matched: false, ok: true },
    ]
    const res = rulePreviewBatchResponseSchema.parse({ results, errors: 1 })
    expect(summarizeRulePreview(res)).toEqual({
      compile: 0,
      errors: 1,
      mismatch: 1,
      unset: 1,
      ok: 1,
    })
    const compile = rulePreviewBatchResponseSchema.parse({
      compile_error: 'invalid match',
      errors: 4,
      results: results.map(({ expected, index }) => ({
        index,
        expected,
        matched: false,
        ok: false,
      })),
    })
    expect(summarizeRulePreview(compile)).toEqual({
      compile: 1,
      errors: 0,
      mismatch: 0,
      unset: 0,
      ok: 0,
    })
    expect(rulePreviewBatchResponseSchema.safeParse({ results, errors: 0 }).success).toBe(false)
    expect(
      rulePreviewBatchResponseSchema.safeParse({ results: results.reverse(), errors: 1 }).success,
    ).toBe(false)
  })
})
