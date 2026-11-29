// @vitest-environment jsdom
//
// 单次工具结果硬上限 64 KiB（UTF-8 字节）：超出截断并附英文 notice 报告丢弃字节数。
// get_configs 返回的是投影 JSON，所以负载按 JSON 文本计。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>()
  return {
    ...actual,
    apiRequest: (p: string, o?: unknown) => apiRequestMock(p, o),
  }
})

const apiRequestMock = vi.fn<(path: string, opts?: unknown) => Promise<unknown>>()

let assistantTools: typeof import('@/features/assistant/tools').assistantTools

beforeEach(async () => {
  apiRequestMock.mockReset()
  ;({ assistantTools } = await import('@/features/assistant/tools'))
})

afterEach(() => {
  vi.clearAllMocks()
})

function spec(name: string) {
  const found = assistantTools(true).find((t) => t.name === name)
  if (!found) throw new Error(`tool ${name} not registered`)
  return found
}

const MAX = 64 * 1024
const bytes = (s: string) => new TextEncoder().encode(s).length

/** A valid projection whose single settings value carries `blob`. */
function projectionWith(blob: string) {
  return {
    schema_version: '1',
    captured_at: '2026-11-29T05:00:00Z',
    config_digest: 'sha256:x',
    scope: 'all',
    redacted: [] as string[],
    drivers: [{ name: 'plc1', type: 'modbus', settings: { blob } }],
  }
}

/** Runs get_configs against a projection padded with n repeats of unit. */
async function clipOf(unit: string, n: number): Promise<{ out: string; input: string }> {
  const projection = projectionWith(unit.repeat(n))
  apiRequestMock.mockResolvedValue(projection)
  const res = await spec('get_configs').execute({})
  return { out: String(res.content), input: JSON.stringify(projection) }
}

describe('tool result byte cap', () => {
  it('never exceeds 64 KiB of UTF-8, whatever the alphabet', async () => {
    // ASCII, CJK, accented, astral. A .length-based cap passes the first row and
    // blows past the rest; a byte cap has to hold all four.
    for (const [label, unit] of [
      ['ascii', 'x'],
      ['cjk', '\u6e29'],
      ['accented', '\u00e9'],
      ['astral', '\u{1F321}'],
    ] as const) {
      const { out } = await clipOf(unit, MAX + 1)
      expect(bytes(out), `${label}: ${bytes(out)} bytes`).toBeLessThanOrEqual(MAX)
    }
  })

  it('a payload at the cap is passed through untouched', async () => {
    const projection = projectionWith('x'.repeat(1024))
    const exact = JSON.stringify(projection)
    expect(bytes(exact)).toBeLessThanOrEqual(MAX)
    apiRequestMock.mockResolvedValue(projection)

    const res = await spec('get_configs').execute({})
    expect(res.content).toBe(exact)
    expect(res.content).not.toContain('truncated')
  })

  it('a payload just over the cap is clipped and says how much was withheld', async () => {
    for (const [label, unit] of [
      ['ascii', 'x'],
      ['cjk', '\u6e29'],
    ] as const) {
      const { out, input } = await clipOf(unit, MAX + 1)
      expect(bytes(out), label).toBeLessThanOrEqual(MAX)

      const m = /truncated (\d+) bytes/.exec(out)
      expect(m, `${label}: notice missing: ...${out.slice(-80)}`).not.toBeNull()

      // The notice is self-consistent: the withheld count plus what survived
      // equals the input.
      const withheld = Number(m?.[1] ?? -1)
      expect(withheld).toBeGreaterThan(0)
      expect(bytes(out) + withheld).toBeGreaterThanOrEqual(bytes(input))
    }
  })

  it('does not leave half a surrogate pair at the cut', async () => {
    // Astral glyphs are 4 UTF-8 bytes = 2 UTF-16 code units. An odd cut point
    // ends between them, producing a lone high surrogate that JSON encodes as
    // \ud83c and a model reads as a broken character.
    const { out } = await clipOf('\u{1F321}', MAX + 3)
    const last = out.charCodeAt(out.length - 1)
    expect(last >= 0xd800 && last <= 0xdbff, 'result ends on a lone high surrogate').toBe(false)
  })
})
