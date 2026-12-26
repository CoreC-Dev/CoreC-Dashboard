import { prepareWrite } from '@/api/writePreview'
import type { WriteTarget } from '@/api/writeTarget'
import { WriteFailure, writeFailureKind } from '@/lib/writeValidation'
import type { ToolResult } from '@/types/assistant'
import { DATA_TYPES } from '@/types/config'
import type { WriteCommand } from '@/types/models'

/** Do not silently drop a malformed raw flag or substitute a different address. */
export async function prepareToolWrite(args: Record<string, unknown>, target: WriteTarget) {
  const { driver, device, tag, value, raw } = args
  const type = DATA_TYPES.find((name) => name === args.type)
  if (
    !type ||
    typeof driver !== 'string' ||
    typeof tag !== 'string' ||
    (raw !== undefined && typeof raw !== 'boolean') ||
    (device !== undefined && typeof device !== 'string')
  )
    throw new WriteFailure('unsent')
  const command: WriteCommand = { driver, tag, type, value }
  if (device !== undefined) command.device = device
  if (raw !== undefined) command.raw = raw
  return prepareWrite(command, target)
}

export function failedTool(error: unknown, reason: string, write: boolean): ToolResult {
  const outcome = write ? writeFailureKind(error) : undefined
  return {
    content: JSON.stringify({ error: reason, outcome }),
    failed: true,
    toolError: reason,
    outcome,
  }
}
