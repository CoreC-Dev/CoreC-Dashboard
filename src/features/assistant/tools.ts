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
  getDriverTags,
  getPausedDrivers,
  getRules,
  getStats,
  getTags,
  getTransport,
  getTransports,
  pauseDriver,
  previewRulesBatch,
  resumeDriver,
  validateConfigs,
  writeTag,
} from '@/api/endpoints'
import { getTagsCatalog } from '@/api/endpoints/tagCatalog'
import contract from '@/features/assistant/tools.contract.json'
import type { AssistantToolSpec, ToolResult } from '@/features/assistant/types'
import { clip } from '@/lib/clipText'
import type { WriteCommand } from '@/types/models'
import { rulePreviewBatchInputSchema } from '@/types/rulePreview'
import { tagCatalogParamsSchema } from '@/types/tagCatalog'

/** Points listed per call; more is a flood, and the UI has filters for it. */
const MAX_LISTED_TAGS = 50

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

async function run(fn: () => Promise<{ content: string; summary: string }>): Promise<ToolResult> {
  try {
    const r = await fn()
    return { content: clip(r.content), summary: r.summary }
  } catch (err) {
    // Failed calls still return something to the model, with the engine's
    // words intact: "is read-only (protect: read-only)" and "429 ... retry in"
    // are actionable, "tool failed" is not.
    const reason = reasonOf(err)
    return { content: JSON.stringify({ error: reason }), failed: true, toolError: reason }
  }
}

function argStr(args: Record<string, unknown>, key: string): string {
  const v = args[key]
  return typeof v === 'string' ? v : ''
}

/**
 * filterPoints narrows a /tags snapshot to the names a query asked for.
 *
 * `exact` covers corec-mcp's read_tag: it returns just the named point, and an
 * empty list on a miss.
 *
 * Empty needle = no filter (the whole snapshot), in both modes.
 */
export function filterPoints(
  entries: [string, unknown][],
  needle: string,
  exact: boolean,
): [string, unknown][] {
  if (!needle) return entries
  return entries.filter(([name]) => (exact ? name === needle : name.includes(needle)))
}

type Executor = (args: Record<string, unknown>) => Promise<ToolResult>

/** One executor per contract tool; the contract supplies name/schema/class. */
const executors: Record<string, Executor> = {
  list_drivers: () =>
    run(async () => {
      const res = await getDrivers()
      const drivers = (res.drivers ?? []).map((d) => ({
        name: d.name,
        type: d.type,
        state: d.state,
        last_error: d.last_error,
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
      return {
        content: JSON.stringify({
          name: d.name,
          type: d.type,
          state: d.state,
          last_read: d.last_read,
          last_error: d.last_error,
          tag_count: d.tag_count,
          error_count: d.error_count,
          reconnect_count: d.reconnect_count,
        }),
        summary: `${name}: state ${d.state}`,
      }
    }),

  list_tags: (args) =>
    run(async () => {
      const driver = argStr(args, 'driver')
      const needle = argStr(args, 'tag')
      // The per-driver route returns {tags: null} for an unknown driver
      // rather than 404 (src/types/api.ts), so null is a normal answer here.
      const res = driver ? await getDriverTags(driver) : await getTags()
      if (res.tags === null) {
        return {
          content: JSON.stringify({ tags: null, note: `no cached values for driver ${driver}` }),
          summary: `${driver}: no cached values`,
        }
      }
      const entries = Object.entries(res.tags)
      const filtered = filterPoints(entries, needle, false)
      const capped = filtered.slice(0, MAX_LISTED_TAGS)
      const tags = Object.fromEntries(capped)
      //   matched  is how many the filter hit
      //   returned is how many are in this object, so the two can be compared
      const out = { tags, matched: filtered.length, returned: capped.length }
      if (filtered.length > MAX_LISTED_TAGS) {
        Object.assign(out, {
          note: `showing ${MAX_LISTED_TAGS} of ${filtered.length}; narrow by driver/tag`,
        })
      }
      return { content: JSON.stringify(out), summary: `${filtered.length} tag(s)` }
    }),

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
      const mismatches = res.results.filter((r) => !r.ok && !r.error).length
      return {
        content: JSON.stringify(res),
        summary: `${res.results.length} case(s), ${mismatches} mismatch(es), ${res.errors} error(s)`,
      }
    }),

  read_tag: (args) =>
    run(async () => {
      const driver = argStr(args, 'driver')
      const tag = argStr(args, 'tag')
      if (!driver || !tag) throw new Error('read_tag requires non-empty driver and tag')
      const res = await getDriverTags(driver)
      if (res.tags === null) {
        return {
          content: JSON.stringify({ tags: {}, note: `no cached values for driver ${driver}` }),
          summary: `${driver}/${tag}: no cached values`,
        }
      }
      const found = res.tags[tag]
      const tags = found === undefined ? {} : { [tag]: found }
      return {
        content: JSON.stringify({ tags }),
        summary: found === undefined ? `${driver}/${tag}: no such point` : `${driver}/${tag}`,
      }
    }),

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
      const source = argStr(args, 'source') === 'ingress' ? 'ingress' : undefined
      const driver = argStr(args, 'driver')
      const tag = argStr(args, 'tag')
      const res = await getDeadLetters(source)
      const entries = (res.failed_writes ?? []).filter(
        (e) => (!driver || e.command.driver === driver) && (!tag || e.command.tag === tag),
      )
      return {
        content: JSON.stringify({ failed_writes: entries, count: entries.length }),
        summary: `${entries.length} failed write(s)`,
      }
    }),

  diagnostics_snapshot: (args) =>
    run(async () => {
      const include = argStr(args, 'include')
      const limit = typeof args.limit === 'number' ? args.limit : undefined
      const snapshot = await getDiagnosticsSnapshot({
        driver: argStr(args, 'driver') || undefined,
        transport: argStr(args, 'transport') || undefined,
        tag: argStr(args, 'tag') || undefined,
        since: argStr(args, 'since') || undefined,
        until: argStr(args, 'until') || undefined,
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
        summary: `${snapshot.evidence.length} evidence item(s), ${snapshot.unavailable.length} gap(s)`,
      }
    }),

  list_alerts: (args) =>
    run(async () => {
      const driver = argStr(args, 'driver')
      const res = await getAlerts()
      const alerts = res.alerts
        .filter((a) => !driver || a.driver === driver)
        .map((a) => ({
          key: a.key,
          rule: a.rule,
          driver: a.driver,
          tag: a.tag,
          quality: a.quality,
          count: a.count,
          acked: a.acked,
          last_fired: a.last_fired,
        }))
      // active_count/unacked_count are counted over the filtered set;
      // total_active/total_acked keep the engine-wide figures from /alerts.
      const active = alerts.length
      const acked = alerts.filter((a) => a.acked).length
      return {
        content: JSON.stringify({
          active_count: active,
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
      const scope = argStr(args, 'scope')
      const name = argStr(args, 'name')
      const allowedScopes = ['all', 'global', 'drivers', 'transports', 'rules'] as const
      type Scope = (typeof allowedScopes)[number]
      const projection = await getConfigProjection({
        ...(scope && (allowedScopes as readonly string[]).includes(scope)
          ? { scope: scope as Scope }
          : {}),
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

  write_tag: (args) =>
    run(async () => {
      const driver = argStr(args, 'driver')
      const tag = argStr(args, 'tag')
      if (!driver) throw new Error('write_tag requires a non-empty driver')
      if (!tag) throw new Error('write_tag requires a non-empty tag')
      const type = argStr(args, 'type') as WriteCommand['type']
      const cmd: WriteCommand = { driver, tag, type, value: args.value }
      if (args.raw === true) cmd.raw = true
      const res = await writeTag(cmd)
      return { content: JSON.stringify(res), summary: `wrote ${driver}/${tag}` }
    }),

  pause_driver: (args) =>
    run(async () => {
      const name = argStr(args, 'name')
      if (!name.trim()) throw new Error('pause_driver requires a non-empty name')
      await pauseDriver(name)
      return { content: JSON.stringify({ paused: name }), summary: `paused ${name}` }
    }),

  resume_driver: (args) =>
    run(async () => {
      const name = argStr(args, 'name')
      if (!name.trim()) throw new Error('resume_driver requires a non-empty name')
      await resumeDriver(name)
      return { content: JSON.stringify({ resumed: name }), summary: `resumed ${name}` }
    }),

  ack_alert: (args) =>
    run(async () => {
      const key = argStr(args, 'key')
      if (!key) throw new Error('ack_alert requires a non-empty key')
      await ackAlert(key)
      return { content: JSON.stringify({ acknowledged: key }), summary: `acked ${key}` }
    }),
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
      execute: executors[t.name],
    }))
}
