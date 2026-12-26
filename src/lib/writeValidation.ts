import type { TFunction } from 'i18next'
import { DATA_TYPES, type DataTypeString } from '@/types/config'
import type { WriteCommand } from '@/types/models'

const NUMERIC_RANGES: Partial<Record<DataTypeString, [number, number]>> = {
  int8: [-128, 127],
  int16: [-32768, 32767],
  int32: [-2147483648, 2147483647],
  int64: [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
  uint8: [0, 255],
  uint16: [0, 65535],
  uint32: [0, 4294967295],
  uint64: [0, Number.MAX_SAFE_INTEGER],
  float32: [-3.4028234663852886e38, 3.4028234663852886e38],
  float64: [-Number.MAX_VALUE, Number.MAX_VALUE],
}

export type WriteFailureKind = 'rejected' | 'unknown' | 'unsent'
export type WriteIssue =
  | 'invalidCommand'
  | 'targetChanged'
  | 'cannotVerify'
  | 'readOnly'
  | 'ambiguous'
  | 'routeChanged'
  | 'invalidRaw'

/** No HTTP body, credentials or command payload belongs in an exception. */
export class WriteFailure extends Error {
  constructor(
    readonly kind: WriteFailureKind,
    readonly issue: WriteIssue = 'invalidCommand',
    readonly reason = '',
  ) {
    super(reason || (kind === 'unsent' ? issue : kind))
    this.name = 'WriteFailure'
  }
}

export function writeFailureKind(error: unknown): WriteFailureKind {
  if (error instanceof WriteFailure) return error.kind
  if (error && typeof error === 'object' && 'status' in error && typeof error.status === 'number') {
    if (error.status === 0) return 'unsent'
    if (error.status >= 400 && error.status < 500 && error.status !== 408) return 'rejected'
  }
  return 'unknown'
}

export function writeErrorMessage(error: unknown, t: TFunction): string {
  const kind = writeFailureKind(error)
  if (kind === 'unknown') return t('write.unknown')
  if (kind === 'unsent')
    return t(`write.${error instanceof WriteFailure ? error.issue : 'targetChanged'}`)
  const reason =
    error instanceof WriteFailure ? error.reason : error instanceof Error ? error.message : ''
  return [t('write.rejected'), reason].filter(Boolean).join(' · ')
}

export function writeType(type: WriteCommand['type']): DataTypeString {
  const dt = typeof type === 'number' ? DATA_TYPES[type] : type
  if (!dt || !DATA_TYPES.includes(dt)) throw new WriteFailure('unsent')
  return dt
}

type Scalar = string | number | boolean
type Conversion = { value: Scalar } | { error: string; options?: Record<string, string | number> }

function convert(raw: string, dt: DataTypeString): Conversion {
  const v = raw.trim()
  if (dt === 'bool') {
    if (/^(true|1)$/i.test(v)) return { value: true }
    if (/^(false|0)$/i.test(v)) return { value: false }
    return { error: 'write.errBoolInvalid' }
  }
  if (dt === 'string') return { value: raw }
  if (dt === 'bytes') {
    try {
      if (btoa(atob(raw)) === raw) return { value: raw }
    } catch {
      /* not a base64 string */
    }
    return { error: 'write.errBytes' }
  }
  const range = NUMERIC_RANGES[dt]
  if (!DATA_TYPES.includes(dt) || !range) return { error: 'write.invalidCommand' }
  const n = Number(v)
  if (!v || Number.isNaN(n)) return { error: 'write.errNotNumber', options: { raw, dt } }
  if (!Number.isFinite(n)) return { error: 'write.errNotFinite' }
  // Check the token too: Number('9007199254740991.1') has already lost the fraction.
  if (
    !dt.startsWith('float') &&
    (!Number.isInteger(n) || !/^(?:[+-]?\d+|0x[\da-f]+|0b[01]+|0o[0-7]+)$/i.test(v))
  ) {
    return { error: 'write.errNotInteger', options: { raw, dt } }
  }
  if (
    n < range[0] ||
    n > range[1] ||
    (dt === 'float32' && n !== 0 && Math.fround(n) === 0) ||
    (n === 0 && /[1-9]/.test(v.split(/e/i)[0]))
  ) {
    return { error: 'write.errOutOfRange', options: { n, dt, min: range[0], max: range[1] } }
  }
  return { value: n === 0 ? 0 : n }
}

export function validateValue(raw: string, dt: DataTypeString, t: TFunction): string | null {
  const result = convert(raw, dt)
  if ('value' in result) return null
  return result.options ? t(result.error, result.options) : t(result.error)
}

export function parseWriteValue(raw: string, dt: DataTypeString): Scalar {
  const result = convert(raw, dt)
  if ('error' in result) throw new WriteFailure('unsent')
  return result.value
}

/** Build the only fields allowed back onto the wire, including for a replay. */
export function normalizeWriteCommand(cmd: WriteCommand): WriteCommand {
  const { driver, device, tag, value, raw } = cmd
  const dt = writeType(cmd.type)
  if (
    typeof driver !== 'string' ||
    !driver.trim() ||
    typeof tag !== 'string' ||
    !tag.trim() ||
    (device !== undefined && typeof device !== 'string') ||
    (raw !== undefined && typeof raw !== 'boolean') ||
    !(
      typeof value === 'string' ||
      (typeof value === 'boolean' && dt === 'bool') ||
      (typeof value === 'number' && dt !== 'string' && dt !== 'bytes')
    )
  ) {
    throw new WriteFailure('unsent')
  }
  return Object.freeze({
    driver,
    ...(device ? { device } : {}),
    tag,
    type: cmd.type,
    value: parseWriteValue(String(value), dt),
    ...(raw !== undefined ? { raw } : {}),
  })
}

export const assertWriteCommand = normalizeWriteCommand

/** Device-side input to the encoder; the read transform uses zero scale as identity. */
export function expectedRaw(
  cmd: WriteCommand,
  scale = 0,
  offset = 0,
  destinationType = writeType(cmd.type),
): unknown {
  if (typeof cmd.value !== 'number') return cmd.value
  const dt = writeType(cmd.type)
  const input = dt === 'float32' ? Math.fround(cmd.value) : cmd.value
  const raw = cmd.raw ? input : (input - offset) / (scale || 1)
  if (!Number.isFinite(raw) || 'error' in convert(String(raw), destinationType))
    throw new WriteFailure('unsent', 'invalidRaw')
  return raw
}
