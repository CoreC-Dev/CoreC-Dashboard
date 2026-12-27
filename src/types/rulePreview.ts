import { z } from 'zod'
import { DATA_TYPES, type DataType } from '@/types/config'

const utf8 = new TextEncoder()
const maxBodyBytes = 1024 * 1024
const validUnicode = (s: string) => !/[\uD800-\uDFFF]/u.test(s)
const text = z.string().refine(validUnicode, 'Invalid Unicode')

export const ruleExpressionSchema = text
  .refine((s) => /\P{White_Space}/u.test(s), 'Match expression is required')
  .refine((s) => utf8.encode(s).length <= 16 * 1024, 'Rule expression exceeds 16 KiB')

const integerRanges = {
  int8: [-128, 127],
  int16: [-32768, 32767],
  int32: [-2147483648, 2147483647],
  int64: [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
  uint8: [0, 255],
  uint16: [0, 65535],
  uint32: [0, 4294967295],
  uint64: [0, Number.MAX_SAFE_INTEGER],
} as const

function validBytes(value: string): boolean {
  try {
    return btoa(atob(value)) === value
  } catch {
    return false
  }
}

const scalar = z.union([z.number().finite(), z.boolean(), text, z.null()])
const quality = z.int().min(0).max(2)
const timestamp = z.iso.datetime({ offset: true }).refine((s) => !/\.\d{10}/.test(s))
const metadata = z.custom<Record<string, string>>(
  (value) =>
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value)) &&
    Object.entries(value).every(
      ([key, entry]) => validUnicode(key) && typeof entry === 'string' && validUnicode(entry),
    ),
)
const point = z.strictObject({
  driver: text.optional(),
  device: text.optional(),
  group: text.optional(),
  tag: text.optional(),
  quality: quality.optional(),
  timestamp: timestamp.optional(),
  metadata: metadata.optional(),
  is_stale: z.boolean().optional(),
  type: z
    .union([
      z.enum(DATA_TYPES),
      z
        .int()
        .min(0)
        .max(DATA_TYPES.length - 1),
    ])
    .optional(),
  value: scalar.optional(),
})

function validValue({ type, value, quality }: z.infer<typeof point>): boolean {
  if (value === null) return quality === 1
  const name = typeof type === 'number' ? DATA_TYPES[type] : type
  if (name === undefined) return typeof value !== 'number' || Math.abs(value) < 2 ** 53
  if (name === 'bool') return typeof value === 'boolean'
  if (name === 'string') return typeof value === 'string'
  if (name === 'bytes') return typeof value === 'string' && validBytes(value)
  if (typeof value !== 'number') return false
  if (name === 'float64') return true
  if (name === 'float32') {
    const rounded = Math.fround(value)
    return Number.isFinite(rounded) && (value === 0 || rounded !== 0)
  }
  const [min, max] = integerRanges[name]
  return (
    Number.isSafeInteger(value) &&
    value >= min &&
    value <= max &&
    !(name.startsWith('u') && Object.is(value, -0))
  )
}

const invalidValue = { path: ['value'], message: 'Value does not match the type, range or quality' }
export const rulePreviewPointSchema = point.refine(validValue, invalidValue)

/** Generated samples are complete; the preview API also accepts partial points. */
export const ruleSamplePointSchema = point
  .extend({
    driver: text.min(1).max(120),
    device: text.max(120).optional(),
    group: text.max(120).optional(),
    tag: text.min(1).max(120),
    quality,
    timestamp,
    type: z.enum(DATA_TYPES),
    value: scalar.refine((v) => typeof v !== 'string' || v.length <= 500),
  })
  .refine(validValue, invalidValue)

export const rulePreviewBatchInputSchema = z
  .strictObject({
    match: ruleExpressionSchema,
    cases: z
      .array(z.strictObject({ point: rulePreviewPointSchema, expected: z.boolean().optional() }))
      .min(1)
      .max(20),
  })
  .refine(
    (body) => utf8.encode(JSON.stringify(body)).length <= maxBodyBytes,
    'Preview exceeds 1 MiB',
  )

/** JSON.parse alone loses duplicate keys, integer syntax, and underflows before Zod can check them. */
export function parseRulePreviewJson(source: string): unknown {
  if (utf8.encode(source).length > maxBodyBytes) throw new Error('Preview exceeds 1 MiB')
  const parsed: unknown = JSON.parse(source)
  const stack: Map<string, string>[] = []
  let key: string | undefined
  // JSON.parse has already checked grammar. Retain raw scalar tokens by object and decoded key,
  // including when type follows value. This does not depend on reviver context.source support.
  for (const [token, colon] of source.matchAll(
    /"(?:[^"\\]|\\.)*"(\s*:)?|[{}]|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g,
  )) {
    const fields = stack.at(-1)
    if (token === '{') stack.push(new Map())
    else if (token === '}') {
      if (fields) checkNumericTokens(fields)
      stack.pop()
    } else if (colon && fields) {
      key = JSON.parse(token.substring(0, token.length - colon.length)) as string
      if (!validUnicode(key) || fields.has(key)) throw new Error('Invalid or duplicate preview key')
      fields.set(key, '')
      continue
    } else {
      if (token.startsWith('"') && !validUnicode(JSON.parse(token)))
        throw new Error('Invalid Unicode')
      if (fields && key !== undefined) fields.set(key, token)
    }
    key = undefined
  }
  return parsed
}

function checkNumericTokens(fields: Map<string, string>) {
  for (const key of ['type', 'quality']) {
    const token = fields.get(key)
    if (token && !token.startsWith('"') && !/^-?\d+$/.test(token)) throw new Error(`Invalid ${key}`)
  }
  const raw = fields.get('value')
  if (!raw || raw.startsWith('"')) return
  const type = fields.get('type')
  const name: DataType | undefined = type?.startsWith('"')
    ? JSON.parse(type)
    : DATA_TYPES[Number(type)]
  if (name && Object.hasOwn(integerRanges, name) && !/^-?\d+$/.test(raw)) {
    throw new Error('Expected an integer token')
  }
  const value = Number(raw)
  if (!Number.isFinite(value) || (value === 0 && /[1-9]/.test(raw.split(/[eE]/)[0]))) {
    throw new Error('Number outside float64 range')
  }
  if (name !== 'float32' && name !== 'float64' && Math.abs(value) >= 2 ** 53) {
    throw new Error('Unsafe integer')
  }
}
