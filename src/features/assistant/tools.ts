/**
 * features/assistant/tools.ts - the assistant's tool surface.
 *
 * tools.contract.json is CoreC's `cmd/corec-mcp/tools_manifest.json`, vendored
 * verbatim. The contract is the single source for a tool's name, read/write
 * class, description and argument schema; this file only supplies the local
 * executor. Every contract tool must have an executor and every executor must
 * be in the contract — the module fails to load otherwise, and
 * scripts/check-tools-contract.mjs re-checks the vendored copy against the
 * sibling CoreC checkout in CI.
 *
 * Execution does not reimplement the engine: every executor calls the existing
 * @/api/endpoints wrapper, so per-tag write protection, write pacing and the
 * config validation chain apply unchanged, and a failure carries the engine's
 * own words in toolError.
 *
 * Write tools are only REGISTERED when allowWrite is true. With writes off
 * they are absent from the list the model sees - not present-and-refused.
 */
import { ApiError, extractApiError } from '@/api/client'
import {
  ackAlert,
  getAlerts,
  getConfigProjection,
  getDeadLetters,
  getDiagnosticsSnapshot,
  getDriver,
  getDrivers,
  getPausedDrivers,
  getRules,
  getStats,
  getTransport,
  getTransports,
  pauseDriver,
  previewRulesBatch,
  resumeDriver,
  validateConfigs,
  writeTag,
} from '@/api/endpoints'
import { getTagsCatalog } from '@/api/endpoints/tagCatalog'
import { captureWriteTarget } from '@/api/writeTarget'
import { inspectControl } from '@/features/assistant/controlReview'
import contract from '@/features/assistant/tools.contract.json'
import { filterArg, tagResults } from '@/features/assistant/toolTags'
import { failedTool, prepareToolWrite } from '@/features/assistant/toolWrite'
import type { AssistantToolSpec, ToolResult } from '@/features/assistant/types'
import { clip } from '@/lib/clipText'
import { WriteFailure } from '@/lib/writeValidation'
import { summarizeRulePreview } from '@/types/ruleCases'
import { rulePreviewBatchInputSchema } from '@/types/rulePreview'
import { tagCatalogParamsSchema } from '@/types/tagCatalog'

export { filterPoints } from '@/features/assistant/toolTags'

interface ContractTool {
  name: string
  title: string
  class: 'read' | 'write'
  write: boolean
  description: string
  input_schema: Record<string, unknown>
  danger: 'none' | 'medium' | 'high'
  rest: { method: 'GET' | 'POST'; path: string }
}

/** The vendored contract, typed. */
const contractTools = contract.tools as ContractTool[]

/**
 * The engine's own reason text, verbatim - never paraphrased or swallowed.
 *
 * ApiError.message is the transport's summary ("API request failed: 429 Too Many
 * Requests"); the engine's sentence is in .body, and for a refused write that
 * sentence is the whole answer: "is read-only (protect: read-only)" says the
 * point is guarded, "accepts a write every 200ms (retry in 187ms)" says back off
 * and by how much. Both come back as a 4xx whose status line is identical.
 */
function reasonOf(err: unknown): string {
  if (err instanceof ApiError) {
    return err.body ? extractApiError(err.body, err.message) : err.message || `HTTP ${err.status}`
  }
  return err instanceof Error ? err.message : String(err)
}

async function run(fn: () => Promise<ToolResult>, write = false): Promise<ToolResult> {
  try {
    const result = await fn()
    const content = clip(result.content)
    return { ...result, content, ...(content !== result.content ? { evidence: false } : {}) }
  } catch (err) {
    return failedTool(err, reasonOf(err), write)
  }
}

function argStr(args: Record<string, unknown>, key: string): string {
  const v = args[key]
  return typeof v === 'string' ? v : ''
}

type Executor = AssistantToolSpec['execute']

/** One executor per contract tool; the contract supplies name/schema/class. */
const executors: Record<string, Executor> = {
  list_drivers: () =>
    run(async () => {
      const res = await getDrivers()
      if (!Array.isArray(res.drivers)) throw new Error('invalid driver list')
      const drivers = res.drivers.map((d) => ({
        name: d.name,
        type: d.type,
        state: d.state,
        last_error: d.last_error,
        write_revision: d.write_revision,
        write_route: d.write_route,
        can_write: d.can_write,
        tag_count: d.tag_count,
      }))
      return {
        content: JSON.stringify({ drivers }),
        summary: `${drivers.length} driver(s)`,
      }
    }),

  driver_status: (args) =>
    run(async () => {
      const name = argStr(args, 'name')
      if (!name.trim()) throw new Error('driver_status requires a non-empty name')
      const d = await getDriver(name)
      if (d.name !== name || typeof d.state !== 'number') throw new Error('invalid driver response')
      return {
        content: JSON.stringify({
          name: d.name,
          type: d.type,
          state: d.state,
          write_revision: d.write_revision,
          write_route: d.write_route,
          can_write: d.can_write,
          last_read: d.last_read,
          last_error: d.last_error,
          tag_count: d.tag_count,
          error_count: d.error_count,
          reconnect_count: d.reconnect_count,
        }),
        summary: `${name}: state ${d.state}`,
      }
    }),

  list_tags: (args) => run(() => tagResults(args, false)),

  get_tags_catalog: (args) =>
    run(async () => {
      const res = await getTagsCatalog(tagCatalogParamsSchema.parse(args))
      return {
        // Keep the continuation token ahead of potentially clipped point data.
        content: JSON.stringify({ total: res.total, next_cursor: res.next_cursor, tags: res.tags }),
        summary: `${res.tags.length} of ${res.total} configured point(s)${res.next_cursor ? ', more pages available' : ''}`,
      }
    }),

  preview_rules_batch: (args) =>
    run(async () => {
      const { match, cases } = rulePreviewBatchInputSchema.parse(args)
      const res = await previewRulesBatch(match, cases)
      if (
        res.results.length !== cases.length ||
        res.results.some((r, i) => r.index !== i || r.expected !== cases[i].expected)
      )
        throw new Error('Preview response does not match submitted cases')
      const counts = summarizeRulePreview(res)
      return {
        content: JSON.stringify(res),
        summary: `${res.results.length} case(s), ${counts.compile} compile error(s), ${counts.errors} error(s), ${counts.mismatch} mismatch(es), ${counts.unset} unset, ${counts.ok} passed`,
      }
    }),

  read_tag: (args) => run(() => tagResults(args, true)),

  list_transports: () =>
    run(async () => {
      const res = await getTransports()
      const transports = (res.transports ?? []).map((t) => ({
        name: t.name,
        type: t.type,
        state: t.state,
        published: t.published,
        failed: t.failed,
        queue_size: t.queue_size,
        dropped_commands: t.dropped_commands,
        delivery: t.delivery,
        last_publish: t.last_publish,
        endpoint: t.endpoint,
      }))
      return {
        content: JSON.stringify({ transports }),
        summary: `${transports.length} transport(s)`,
      }
    }),

  transport_status: (args) =>
    run(async () => {
      const name = argStr(args, 'name')
      if (!name.trim()) throw new Error('transport_status requires a non-empty name')
      const t = await getTransport(name)
      if (t.name !== name) throw new Error('Unexpected transport identity')
      return { content: JSON.stringify(t), summary: `${name}: state ${t.state}` }
    }),

  get_stats: () =>
    run(async () => {
      const stats = await getStats()
      return { content: JSON.stringify(stats), summary: `engine ${stats.status}` }
    }),

  list_rules: () =>
    run(async () => {
      const res = await getRules()
      const rules = (res.rules ?? []).map((r) => ({
        name: r.name,
        match: r.match,
        action: r.action,
        target: r.target,
        targets: r.targets,
        continue: r.continue,
        index: r.index,
        type: r.type,
        priority: r.priority,
        disabled: r.disabled,
        hit_count: r.hit_count,
        miss_count: r.miss_count,
        eval_errors: r.eval_errors,
      }))
      return { content: JSON.stringify({ rules }), summary: `${rules.length} rule(s)` }
    }),

  failed_writes: (args) =>
    run(async () => {
      const source = filterArg(args, 'source') || 'engine'
      if (source !== 'ingress' && source !== 'engine') throw new Error('invalid source filter')
      const driver = filterArg(args, 'driver')
      const tag = filterArg(args, 'tag')
      const res = await getDeadLetters(source)
      const rows = res.failed_writes === null ? [] : res.failed_writes
      if (
        !Array.isArray(rows) ||
        rows.length !== res.count ||
        rows.some(
          (row) =>
            !row?.command ||
            typeof row.command.driver !== 'string' ||
            typeof row.command.tag !== 'string',
        )
      )
        throw new Error('invalid failed write response')
      const entries = rows.filter(
        (e) => (!driver || e.command.driver === driver) && (!tag || e.command.tag === tag),
      )
      return {
        content: JSON.stringify({ failed_writes: entries, count: entries.length }),
        summary: `${entries.length} failed write(s)`,
      }
    }),

  diagnostics_snapshot: (args) =>
    run(async () => {
      const include = filterArg(args, 'include')
      const limit = typeof args.limit === 'number' ? args.limit : undefined
      if (
        args.limit !== undefined &&
        (!Number.isInteger(limit) || !limit || limit < 1 || limit > 200)
      )
        throw new Error('Invalid evidence limit')
      const snapshot = await getDiagnosticsSnapshot({
        driver: filterArg(args, 'driver') || undefined,
        transport: filterArg(args, 'transport') || undefined,
        tag: filterArg(args, 'tag') || undefined,
        since: filterArg(args, 'since') || undefined,
        until: filterArg(args, 'until') || undefined,
        include: include
          ? include
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          : undefined,
        limit,
      })
      return {
        content: JSON.stringify(snapshot),
        evidence:
          snapshot.evidence.some((e) => e.scope === 'target' && !e.truncated) ||
          (!snapshot.truncated && snapshot.evidence.length > 0 && !snapshot.unavailable.length),
        summary: `${snapshot.evidence.length} evidence item(s), ${snapshot.unavailable.length} gap(s)`,
      }
    }),

  list_alerts: (args) =>
    run(async () => {
      const driver = filterArg(args, 'driver')
      const res = await getAlerts()
      if (
        res.active_count !== res.alerts.length ||
        res.acked_count !== res.alerts.filter((a) => a.acked).length
      )
        throw new Error('inconsistent alert counts')
      const alerts = res.alerts.filter((a) => !driver || a.driver === driver)
      // active_count/unacked_count are counted over the filtered set;
      // total_active/total_acked keep the engine-wide figures from /alerts.
      const active = alerts.length
      const acked = alerts.filter((a) => a.acked).length
      return {
        content: JSON.stringify({
          active_count: active,
          acked_count: acked,
          unacked_count: active - acked,
          total_active: res.active_count,
          total_acked: res.acked_count,
          alerts,
        }),
        summary: `${active} active alert(s)`,
      }
    }),

  get_configs: (args) =>
    run(async () => {
      const scope = filterArg(args, 'scope')
      const name = filterArg(args, 'name')
      const allowedScopes = ['all', 'global', 'drivers', 'transports', 'rules'] as const
      type Scope = (typeof allowedScopes)[number]
      if (scope && !(allowedScopes as readonly string[]).includes(scope))
        throw new Error('invalid config scope')
      const projection = await getConfigProjection({
        ...(scope ? { scope: scope as Scope } : {}),
        ...(name ? { name } : {}),
      })
      const parts = [
        projection.drivers ? `${projection.drivers.length} driver(s)` : '',
        projection.transports ? `${projection.transports.length} transport(s)` : '',
        projection.rules ? `${projection.rules.length} rule(s)` : '',
      ].filter(Boolean)
      return {
        content: JSON.stringify(projection),
        summary: `${parts.join(', ') || 'global only'}${projection.redacted.length > 0 ? `, ${projection.redacted.length} redacted field(s)` : ''}`,
      }
    }),

  list_paused_drivers: () =>
    run(async () => {
      const res = await getPausedDrivers()
      return {
        content: JSON.stringify({ paused: res.paused }),
        summary: `${res.paused.length} paused`,
      }
    }),

  validate_configs: (args) =>
    run(async () => {
      const payload = argStr(args, 'payload')
      if (!payload) throw new Error('validate_configs requires a non-empty payload')
      const res = await validateConfigs(payload)
      return {
        content: JSON.stringify(res),
        summary: res.valid ? 'valid' : `invalid: ${res.error ?? 'see content'}`,
      }
    }),

  write_tag: (args, prepared) =>
    run(async () => {
      const cmd = prepared ?? (await prepareToolWrite(args, captureWriteTarget()))
      const res = await writeTag(cmd)
      if (res?.success === false) throw new WriteFailure('rejected', 'invalidCommand', res.error)
      if (res?.success !== true || res.error) throw new WriteFailure('unknown')
      return {
        content: JSON.stringify({ ...res, outcome: 'confirmed', readback: false }),
        summary: `${cmd.driver}/${cmd.tag}`,
      }
    }, true),

  pause_driver: (args) =>
    run(async () => {
      const name = argStr(args, 'name')
      if (!name.trim()) throw new WriteFailure('unsent')
      if ((await pauseDriver(name)) !== undefined) throw new WriteFailure('unknown')
      return { content: JSON.stringify({ paused: name }), summary: `paused ${name}` }
    }, true),

  resume_driver: (args) =>
    run(async () => {
      const name = argStr(args, 'name')
      if (!name.trim()) throw new WriteFailure('unsent')
      if ((await resumeDriver(name)) !== undefined) throw new WriteFailure('unknown')
      return { content: JSON.stringify({ resumed: name }), summary: `resumed ${name}` }
    }, true),

  ack_alert: (args) =>
    run(async () => {
      const key = argStr(args, 'key')
      if (!key.trim()) throw new WriteFailure('unsent')
      if ((await ackAlert(key)) !== undefined) throw new WriteFailure('unknown')
      return { content: JSON.stringify({ acknowledged: key }), summary: `acked ${key}` }
    }, true),
}

// Fail at load, not at call time: a contract tool without an executor would
// otherwise surface as "unknown tool" in the middle of an operator's session.
const unimplemented = contractTools.filter((t) => !executors[t.name]).map((t) => t.name)
if (unimplemented.length > 0) {
  throw new Error(`assistant contract has tools without executors: ${unimplemented.join(', ')}`)
}

/**
 * assistantTools returns the tools the model is shown: the contract's tools,
 * with their contract description, schema and read/write class.
 *
 * Write tools are omitted entirely unless allowWrite, matching corec-mcp's
 * read-only default.
 */
export function assistantTools(allowWrite: boolean): AssistantToolSpec[] {
  return contractTools
    .filter((t) => allowWrite || t.class === 'read')
    .map((t) => ({
      name: t.name,
      title: t.title,
      description: t.description,
      schema: t.input_schema,
      toolClass: t.class,
      danger: t.danger,
      rest: t.rest,
      ...(t.name === 'write_tag'
        ? { prepare: prepareToolWrite }
        : t.class === 'write'
          ? {
              inspect: (
                args: Record<string, unknown>,
                target: ReturnType<typeof captureWriteTarget>,
              ) => inspectControl(t.name, args, target),
            }
          : {}),
      execute: executors[t.name],
    }))
}
