/**
 * types/diagnostics.ts — the bounded evidence bundle a diagnosis is built from.
 *
 * Mirrors CoreC's GET /diagnostics/snapshot. Parsed at the boundary: a shape
 * change must fail here, not reach a model as half-read evidence.
 */
import { z } from 'zod'
import { deliverySchema } from '@/types/transport'

export const diagnosticsWindowSchema = z.object({
  since: z.string().optional(),
  until: z.string().optional(),
})

export const diagnosticsSubjectSchema = z.object({
  kind: z.string(),
  name: z.string(),
  device: z.string().optional(),
  state: z.string().optional(),
})

const evidenceSchema = z.object({
  id: z.string().min(1),
  kind: z.string().min(1),
  subject: z.string().optional(),
  scope: z.enum(['target', 'related', 'instance']).optional(),
  relation: z.string().optional(),
  captured_at: z.string(),
  values: z.record(z.string(), z.unknown()),
  truncated: z.boolean().optional(),
})

// Diagnostic state is textual; only delivery shares the REST status schema.
export const diagnosticsEvidenceSchema = z.union([
  evidenceSchema.extend({
    kind: z.literal('transport_status'),
    values: z.looseObject({ delivery: deliverySchema.optional() }),
  }),
  evidenceSchema.refine((item) => item.kind !== 'transport_status'),
])

export const diagnosticsGapSchema = z.object({
  kind: z.string(),
  reason: z.string(),
})

export const diagnosticsSnapshotSchema = z.object({
  schema_version: z.string(),
  captured_at: z.string(),
  window: diagnosticsWindowSchema.optional(),
  subjects: z.array(diagnosticsSubjectSchema),
  evidence: z
    .array(diagnosticsEvidenceSchema)
    .refine(
      (items) => new Set(items.map((e) => e.id)).size === items.length,
      'Duplicate observation identity',
    ),
  unavailable: z.array(diagnosticsGapSchema),
  truncated: z.boolean(),
  tag_values_complete: z.boolean().optional(),
  truncated_reasons: z.array(z.string()).optional(),
  truncated_note: z.string().optional(),
})

export type DiagnosticsSnapshot = z.infer<typeof diagnosticsSnapshotSchema>
export type DiagnosticsEvidence = z.infer<typeof diagnosticsEvidenceSchema>

/** Evidence kinds the snapshot can carry; used to label cards and filter. */
export const DIAGNOSTICS_KINDS = [
  'engine_stats',
  'driver_status',
  'transport_status',
  'scheduler_health',
  'tag_value',
  'alerts',
  'dead_letters',
  'write_history',
] as const

export type DiagnosticsKind = (typeof DIAGNOSTICS_KINDS)[number]
