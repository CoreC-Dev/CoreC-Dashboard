import { prepareWrite, writePreview } from '@/api/writePreview'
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
    typeof raw !== 'boolean' ||
    typeof args.write_revision !== 'string' ||
    !args.write_revision.trim() ||
    Object.keys(args).some(
      (k) => !['driver', 'device', 'tag', 'value', 'type', 'raw', 'write_revision'].includes(k),
    ) ||
    (type === 'bool'
      ? typeof value !== 'boolean'
      : type === 'string' || type === 'bytes'
        ? typeof value !== 'string'
        : typeof value !== 'number') ||
    (device !== undefined && (typeof device !== 'string' || !device.trim()))
  )
    throw new WriteFailure('unsent')
  const command: WriteCommand = { driver, tag, type, value }
  if (device !== undefined) command.device = device
  command.raw = raw
  const prepared = await prepareWrite(command, target)
  if (writePreview(prepared)?.destination.revision !== args.write_revision)
    throw new WriteFailure('unsent', 'routeChanged')
  return prepared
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
