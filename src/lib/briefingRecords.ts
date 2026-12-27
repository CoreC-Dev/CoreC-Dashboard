/** Fixed-window selection and record views shared by the REST collector and handover UI. */
import { z } from 'zod'
import type { AiTaskWindow } from '@/types/aiTask'
import {
  BRIEFING_EVIDENCE_BYTES,
  BRIEFING_EVIDENCE_LIMIT,
  BRIEFING_SOURCE_LIMIT,
  type BriefingCoverage,
  type BriefingEvidence,
  type BriefingSnapshot,
  type BriefingSource,
  briefingRecordKind,
} from '@/types/briefing'

export type BriefingObservation = Omit<BriefingEvidence, 'id' | 'source' | 'object_id'> & {
  /** Full local identity; not part of the returned evidence. */
  identity: string
  receipt?: { driver: string; device: string; tag: string; error?: string; transport?: string }
}

/** Quote path components only when a literal name could be mistaken for label syntax. */
export function briefingSubject(driver: string, device: string, tag: string): string {
  const segment = (name: string) => {
    if (name && !/[/"\\\s\p{Cc}\p{Cf}]/u.test(name)) return name
    return JSON.stringify(name).replace(
      /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
      (char) => `\\u{${char.codePointAt(0)?.toString(16)}}`,
    )
  }
  return (device ? [driver, device, tag] : [driver, tag]).map(segment).join('/')
}

/** Resolve IDs strictly within their owning snapshot, including when comparing refreshes. */
export function localBriefingEvidence(snapshot: BriefingSnapshot) {
  return snapshot.evidence.map((row) => snapshot.localReceipts.get(row.id) ?? row)
}

export interface BriefingBatch {
  source: BriefingSource
  observations: BriefingObservation[]
  reason?: string
  has_more?: boolean
  total?: number
  page_limit?: number
  registry_partial?: boolean
}

const instant = z.iso
  .datetime({ offset: true })
  .max(35)
  .refine((s) => !/\.\d{10}/.test(s))

// RFC3339Nano: Date.parse alone cannot distinguish two events within the same millisecond.
function compare(a: string, b: string): number {
  if (a === b) return 0
  const nanos = (s: string) => Number((s.match(/\.(\d+)/)?.[1] ?? '').padEnd(9, '0'))
  return Date.parse(a) - Date.parse(b) || nanos(a) - nanos(b)
}

function prepare(batch: BriefingBatch, window: AiTaskWindow, aliases: Map<string, string>) {
  const { source, observations, reason, has_more, total } = batch
  const received = observations.length
  const coverage: BriefingCoverage = {
    source,
    available: !reason,
    received,
    in_window: 0,
    active: 0,
    included: 0,
    limit: BRIEFING_SOURCE_LIMIT,
    capped: has_more === true || (total !== undefined && total > received),
    invalid_timestamps: 0,
    clipped: 0,
    objects_seen: 0,
    objects_included: 0,
    objects_omitted: 0,
    omitted: {},
    history_bounded: true,
    ...(reason && { reason }),
    ...(has_more !== undefined && { has_more }),
    ...(total !== undefined && { total }),
    ...(batch.registry_partial && { registry_partial: true }),
  }
  if (
    source === 'write_history' &&
    has_more === undefined &&
    total === undefined &&
    received >= (batch.page_limit ?? BRIEFING_SOURCE_LIMIT)
  ) {
    coverage.page_unknown = true
  }

  const objects = new Map<string, string>()
  const rows: BriefingEvidence[] = []
  const receipts = new Map<BriefingEvidence, BriefingEvidence>()
  for (const { identity, receipt, ...row } of observations) {
    const first = row.kind === 'alert_active' ? row.values.first_fired : row.at
    if (
      typeof first !== 'string' ||
      !instant.safeParse(first).success ||
      !instant.safeParse(row.at).success ||
      compare(first, row.at) > 0
    ) {
      coverage.invalid_timestamps++
      continue
    }
    // Active state was read after the window closed. Do not turn it into a window event.
    if (compare(first, window.until) > 0) continue
    if (row.kind === 'alert_active') {
      coverage.active++
      row.values = { ...row.values, started_before_window: compare(first, window.since) < 0 }
    } else {
      if (compare(row.at, window.since) < 0) continue
      coverage.in_window++
    }
    if (!objects.has(identity)) objects.set(identity, `${source}#${objects.size + 1}`)
    const record: BriefingEvidence = {
      ...row,
      source,
      id: `${source}:${rows.length + 1}`,
      object_id: objects.get(identity)!,
    }
    if (!receipt) {
      rows.push(record)
      continue
    }
    const { driver, device, tag } = receipt
    const key = JSON.stringify([driver, device])
    if (device && !aliases.has(key)) aliases.set(key, `device#${aliases.size + 1}`)
    const alias = aliases.get(key) ?? ''
    const values = { ...record.values, driver, tag, ...(alias && { device_alias: alias }) }
    const outbound = { ...record, subject: briefingSubject(driver, alias, tag), values }
    receipts.set(outbound, { ...record, values: { ...values, ...receipt } })
    rows.push(outbound)
  }
  coverage.objects_seen = objects.size
  rows.sort((a, b) => compare(b.at, a.at))

  // Reserve registry state first, then the latest observation of every other object.
  const active: BriefingEvidence[] = []
  const seen = new Set<string>()
  const oldest = new Map<string, BriefingEvidence>()
  for (const row of rows) {
    if (row.kind !== 'alert_active') {
      oldest.set(row.object_id, row)
    } else if (!seen.has(row.object_id)) {
      seen.add(row.object_id)
      active.push(row)
    }
  }
  const representatives: BriefingEvidence[] = []
  const priority: BriefingEvidence[] = []
  const first: BriefingEvidence[] = []
  const rest: BriefingEvidence[] = []
  for (const row of rows) {
    if (row.kind === 'alert_active') continue
    if (!seen.has(row.object_id)) {
      seen.add(row.object_id)
      representatives.push(row)
    } else if (row.kind === 'alert_acked' || briefingRecordKind(row) === 'write_unknown') {
      priority.push(row)
    } else if (oldest.get(row.object_id) === row) {
      first.push(row)
    } else {
      rest.push(row)
    }
  }
  return { coverage, rows, receipts, rounds: [active, representatives, priority, first, rest] }
}

export function retainBriefingRecords(batches: BriefingBatch[], window: AiTaskWindow) {
  const aliases = new Map<string, string>()
  const sources = batches.map((batch) => prepare(batch, window, aliases))
  const localReceipts = new Map<string, BriefingEvidence>()
  const retained = new Set<BriefingEvidence>()
  const encoder = new TextEncoder()
  const byteSize = (row: BriefingEvidence) => encoder.encode(JSON.stringify(row)).byteLength
  let bytes = 2 // JSON array brackets
  // Interleave sources within each priority, before applying either count or UTF-8 limits.
  for (const round of sources[0]?.rounds.keys() ?? []) {
    for (let i = 0; i < BRIEFING_SOURCE_LIMIT; i++) {
      for (const { coverage, rounds, receipts } of sources) {
        const row = rounds[round][i]
        if (!row || coverage.included >= coverage.limit || retained.size >= BRIEFING_EVIDENCE_LIMIT)
          continue
        const receipt = receipts.get(row)
        const size =
          Math.max(byteSize(row), receipt ? byteSize(receipt) : 0) + (retained.size ? 1 : 0)
        if (bytes + size > BRIEFING_EVIDENCE_BYTES) continue
        if (receipt) localReceipts.set(row.id, receipt)
        retained.add(row)
        bytes += size
        coverage.included++
      }
    }
  }

  const evidence: BriefingEvidence[] = []
  const coverage = sources.map(({ coverage, rows }) => {
    const objects = new Set<string>()
    for (const row of rows) {
      if (!retained.has(row)) {
        const kind = briefingRecordKind(row)
        coverage.omitted[kind] = (coverage.omitted[kind] ?? 0) + 1
        coverage.capped = true
        continue
      }
      evidence.push(row)
      objects.add(row.object_id)
      if (row.clipped) coverage.clipped++
      if (row.kind !== 'alert_active') {
        coverage.last_at ??= row.at
        coverage.first_at = row.at
      }
    }
    coverage.objects_included = objects.size
    coverage.objects_omitted = coverage.objects_seen - objects.size
    return coverage
  })
  evidence.sort((a, b) => compare(b.at, a.at))
  const truncated = coverage.some((c) => c.capped || c.invalid_timestamps > 0 || c.clipped > 0)
  const partial =
    truncated || coverage.some((c) => !c.available || c.page_unknown || c.registry_partial)
  return { evidence, localReceipts, coverage, truncated, partial }
}

/** Only explicit receipts qualify; neither active flags, clear events nor error prose are actions. */
export function briefingRecords(evidence: BriefingEvidence[]) {
  const active = evidence.filter((item) => item.kind === 'alert_active')
  const timeline = evidence
    .filter((item) => item.kind !== 'alert_active')
    .sort((a, b) => compare(a.at, b.at))
  const objects = new Map<string, { first: BriefingEvidence; last: BriefingEvidence }>()
  for (const row of timeline) {
    const entry = objects.get(row.object_id)
    if (entry) entry.last = row
    else objects.set(row.object_id, { first: row, last: row })
  }
  const actions = timeline.filter(
    (item) =>
      item.kind === 'alert_acked' ||
      item.kind === 'config_change' ||
      briefingRecordKind(item) === 'write_succeeded',
  )
  const unknown = timeline.filter((item) => briefingRecordKind(item) === 'write_unknown')
  return { active, timeline, actions, unknown, objects: Array.from(objects.values()) }
}
