import { z } from 'zod'
import { DATA_TYPES } from '@/types/config'
import type { DataPoint } from '@/types/models'

export const dataPointSchema = z.object({
  driver: z.string().min(1),
  device: z.string().optional(),
  tag: z.string().min(1),
  group: z.string().optional(),
  value: z.unknown(),
  type: z.enum(DATA_TYPES),
  quality: z.int().min(0).max(2),
  timestamp: z.iso.datetime({ offset: true }),
  metadata: z.record(z.string(), z.string()).optional(),
  is_stale: z.boolean().optional(),
}) satisfies z.ZodType<DataPoint>

export const tagSnapshotSchema = z.object({
  scope: z.strictObject({ driver: z.string() }),
  complete: z.boolean(),
  points: z.array(dataPointSchema),
})

export const legacyTagsSchema = z.object({ tags: z.record(z.string(), dataPointSchema).nullable() })

export type TagSnapshot = z.infer<typeof tagSnapshotSchema> & {
  /** Local monotonic time, captured before the request; not a server timestamp. */
  startedAt: number
}
