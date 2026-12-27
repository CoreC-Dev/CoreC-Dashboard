import { z } from 'zod'
import { type AiTaskRecord, type AiTaskRequest, SNAPSHOT_MAX_AGE_MS } from '@/types/aiTask'
import type { ConfigProjection } from '@/types/api'
import {
  type ConfigProposal,
  type DriverObservation,
  type ReviewInstruction,
  reviewInstructionSchema,
} from '@/types/configProposal'
import { diagnosticsSnapshotSchema } from '@/types/diagnostics'

export function reviewTarget(request: AiTaskRequest): ConfigProposal['target'] | null {
  const { kind, name } = request.target
  if (request.kind !== 'config-proposal') return null
  if (kind === 'config') return { kind: 'global', name: 'global' }
  if (kind === 'driver' || kind === 'transport' || kind === 'rule') return { kind, name }
  return null
}

export function projectionQuery(target: ConfigProposal['target']) {
  const scope = {
    driver: 'drivers',
    transport: 'transports',
    rule: 'rules',
    global: 'global',
  } as const
  return { scope: scope[target.kind], ...(target.kind !== 'global' ? { name: target.name } : {}) }
}

/** Do not forward unrelated settings, even if a server ignores the name filter. */
export function scopedProjection(
  raw: ConfigProjection,
  target: ConfigProposal['target'],
): ConfigProjection {
  const { schema_version, captured_at, config_digest, scope } = raw
  const section = projectionQuery(target).scope
  const redacted = raw.redacted.filter((path) =>
    section === 'global'
      ? path.startsWith('global.')
      : path.startsWith(`${section}[${target.name}].`) ||
        path.startsWith(`${section}.${target.name}.`) ||
        /^\w+(?:\[\d+\]|\.\d+)\./.test(path),
  )
  const projection: ConfigProjection = {
    schema_version,
    captured_at,
    config_digest,
    scope,
    redacted,
  }
  if (!config_digest.trim()) throw new Error('missing configuration digest')
  if (section === 'global') {
    if (!raw.global) throw new Error('missing configuration target')
    return { ...projection, global: raw.global }
  }
  const matches = raw[section]?.filter((item) => item.name === target.name)
  if (matches?.length !== 1) throw new Error('missing or ambiguous configuration target')
  return { ...projection, [section]: matches }
}

export function readInstruction(instruction = ''): ReviewInstruction {
  if (instruction.trimStart().startsWith('{')) {
    try {
      const value: unknown = JSON.parse(instruction)
      const parsed = reviewInstructionSchema.safeParse(value)
      if (parsed.success) return parsed.data
      if (value && typeof value === 'object' && 'goal' in value)
        return { goal: '', constraints: '' }
    } catch {
      /* A plain-text goal can start with a brace. */
    }
  }
  return { goal: instruction.trim(), constraints: '' }
}

const counter = z.number().int().nonnegative().optional()
const statusFields = z.object({
  state: z
    .string()
    .regex(/^[a-z_-]{1,32}$/i)
    .optional(),
  paused: z.boolean().optional(),
  read_count: counter,
  error_count: counter,
  reconnect_count: counter,
  tag_count: counter,
  has_error: z.boolean().optional(),
  last_read: z.iso.datetime({ offset: true }).optional(),
})

/** Only direct status fields, never the diagnosis text, an answer or another subject. */
export function driverObservation(
  task: AiTaskRecord | undefined,
  request: AiTaskRequest,
  now = Date.now(),
): DriverObservation | null {
  if (
    task?.state !== 'done' ||
    task.request.kind !== 'diagnose' ||
    request.target.kind !== 'driver' ||
    task.request.target.kind !== 'driver' ||
    task.request.instanceId !== request.instanceId ||
    task.request.connectionId !== request.connectionId ||
    task.request.target.name !== request.target.name ||
    !task.result ||
    typeof task.result !== 'object' ||
    !('snapshot' in task.result)
  )
    return null
  const snapshot = diagnosticsSnapshotSchema.safeParse(task.result.snapshot)
  const fresh = (at: string) => Date.parse(at) <= now && now - Date.parse(at) <= SNAPSHOT_MAX_AGE_MS
  if (!snapshot.success || !fresh(snapshot.data.captured_at)) return null
  const subject = request.target.name
  const rows = snapshot.data.evidence.filter(
    (item) => item.kind === 'driver_status' && item.subject === subject,
  )
  const row = rows[0]
  if (
    rows.length !== 1 ||
    row.truncated ||
    !fresh(row.captured_at) ||
    ('scope' in row && row.scope !== 'target') ||
    ('driver' in row.values && row.values.driver !== subject)
  )
    return null
  const parsed = statusFields.safeParse(row.values)
  if (!parsed.success || !Object.keys(parsed.data).length) return null
  return { subject, captured_at: row.captured_at, values: parsed.data }
}
