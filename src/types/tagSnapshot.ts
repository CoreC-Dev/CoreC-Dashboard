import { z } from 'zod'
import { DATA_TYPES } from '@/types/config'
import type { DataPoint } from '@/types/models'

const pointName = z.string().regex(/\S/)
const nameOrEmpty = z.string().regex(/^$|\S/)

export const dataPointSchema = z.object({
  driver: pointName,
  device: nameOrEmpty.optional(),
  tag: pointName,
  group: z.string().optional(),
  value: z.unknown().nonoptional(),
  type: z.enum(DATA_TYPES),
  quality: z.int().min(0).max(2),
  timestamp: z.iso.datetime({ offset: true }),
  metadata: z.record(z.string(), z.string()).optional(),
  is_stale: z.boolean().optional(),
}) satisfies z.ZodType<DataPoint>

export const tagSnapshotSchema = z.strictObject({
  scope: z.strictObject({ driver: nameOrEmpty }),
  complete: z.boolean(),
  points: z.array(dataPointSchema),
})

export const POINT_LIST_LIMIT = 50

/** Read-only prefix; a listing cannot be mistaken for a complete reconciliation snapshot. */
export const pointListSchema = z
  .strictObject({
    scope: tagSnapshotSchema.shape.scope,
    matched: z.int().nonnegative(),
    truncated: z.boolean(),
    items: z.array(dataPointSchema).max(POINT_LIST_LIMIT),
  })
  .refine(
    ({ matched, truncated, items }) =>
      items.length === Math.min(matched, POINT_LIST_LIMIT) && truncated === matched > items.length,
    'Inconsistent point list coverage',
  )

export const legacyTagsSchema = z.object({ tags: z.record(z.string(), dataPointSchema).nullable() })

export type TagSnapshot = z.infer<typeof tagSnapshotSchema> & {
  /** Local monotonic time, captured before the request; not a server timestamp. */
  startedAt: number
}
