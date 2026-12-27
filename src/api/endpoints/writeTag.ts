import { getActiveConnection } from '@/api/activeConnection'
import { ApiError, apiRequestFor } from '@/api/client'
import { recheckWrite, writePreview } from '@/api/writePreview'
import { recordWrite, registerWrites, writeRequestId } from '@/api/writeReceipts'
import { assertCurrentTarget, captureWriteTarget } from '@/api/writeTarget'
import { normalizeWriteCommand, WriteFailure, writeFailureKind } from '@/lib/writeValidation'
import type { WriteResponse } from '@/types/api'
import type { WriteCommand } from '@/types/models'

function reason(value: unknown, secret: string): string {
  if (typeof value !== 'string') return ''
  const text = secret ? value.replaceAll(secret, '…') : value
  return text
    .replace(
      /\b(?:bearer\s+|(?:authorization|secret|password|token|api[-_]?key)\s*[:=]\s*)\S+/gi,
      '…',
    )
    .slice(0, 300)
}

function refusal(error: ApiError, secret: string) {
  try {
    return reason(JSON.parse(error.body)?.error, secret) || `HTTP ${error.status}`
  } catch {
    return `HTTP ${error.status}`
  }
}

const submitted = new WeakSet<WriteCommand>()

/** One synchronous attempt. A positive driver acknowledgement isn't a field readback. */
export async function writeTag(input: WriteCommand): Promise<WriteResponse> {
  const preview = writePreview(input)
  const cmd = preview ? input : normalizeWriteCommand(input)
  const target = preview?.target ?? captureWriteTarget()
  if (submitted.has(cmd)) throw new WriteFailure('unsent')
  submitted.add(cmd)
  if (!writeRequestId(cmd)) registerWrites(target, [cmd])
  const request_id = writeRequestId(cmd)
  if (!request_id) throw new WriteFailure('unsent')
  const conn = getActiveConnection()
  try {
    if (!conn) throw new WriteFailure('unsent', 'targetChanged')
    if (preview) await recheckWrite(cmd)
    assertCurrentTarget(target)
    recordWrite(cmd, 'sending')
    assertCurrentTarget(target)
    const result = await apiRequestFor<WriteResponse>(conn, '/write', {
      method: 'POST',
      redirect: 'error',
      body: JSON.stringify({ ...cmd, request_id, write_revision: preview?.destination.revision }),
    })
    if (
      !result ||
      typeof result.success !== 'boolean' ||
      (result.outcome_unknown !== undefined && result.outcome_unknown !== false) ||
      result.request_id !== request_id ||
      Object.keys(result).some(
        (key) => !['success', 'request_id', 'outcome_unknown', 'error'].includes(key),
      ) ||
      (result.error !== undefined && typeof result.error !== 'string') ||
      (result.success && result.error)
    )
      throw new WriteFailure('unknown')
    if (!result.success)
      throw new WriteFailure('rejected', 'invalidCommand', reason(result.error, conn.secret))
    recordWrite(cmd, 'confirmed')
    return { success: true, request_id }
  } catch (error) {
    if (preview && error instanceof ApiError && error.status === 412) {
      const stale = new WriteFailure('unsent', 'routeChanged')
      recordWrite(cmd, stale.kind, stale)
      throw stale
    }
    const kind = writeFailureKind(error)
    const failure =
      error instanceof WriteFailure
        ? error
        : new WriteFailure(
            kind,
            'invalidCommand',
            kind === 'rejected' && error instanceof ApiError
              ? refusal(error, conn?.secret ?? '')
              : '',
          )
    recordWrite(cmd, failure.kind, failure)
    if (kind === 'unknown' && error instanceof ApiError)
      throw new ApiError(error.status, 'Unknown write result')
    throw failure
  }
}
