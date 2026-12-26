import { z } from 'zod'
import { ApiError, apiRequestFor } from '@/api/client'
import type { ProbeTarget } from '@/api/connectionProbe'
import { tagKey } from '@/lib/tagExplorer'

// Project only what is rendered: no values, metadata, match expressions or targets.
const identity = z.object({
  driver: z.string().min(1),
  device: z.string().optional(),
  tag: z.string().min(1),
})
const snapshot = z.object({
  scope: z.object({ driver: z.literal('') }),
  complete: z.boolean(),
  points: z.array(identity),
})
const legacy = z.object({ tags: z.record(z.string(), identity).nullable() })
const rules = z.object({
  rules: z
    .array(
      z.object({
        name: z.string(),
        action: z.string(),
        disabled: z.boolean(),
        hit_count: z.number(),
      }),
    )
    .nullable(),
})

export async function getPointCount(target: ProbeTarget, signal: AbortSignal) {
  try {
    const { complete, points } = snapshot.parse(
      await apiRequestFor(target, '/tags/snapshot', { signal }),
    )
    const count = new Set(points.map(tagKey)).size
    return { count, complete: complete && count === points.length }
  } catch (error) {
    if (signal.aborted || !(error instanceof ApiError) || ![404, 501].includes(error.status))
      throw error
    const { tags } = legacy.parse(await apiRequestFor(target, '/tags', { signal }))
    return { count: new Set(Object.values(tags ?? {}).map(tagKey)).size, complete: false }
  }
}

export async function getRuleSummary(target: ProbeTarget, signal: AbortSignal) {
  const raw = await apiRequestFor(target, '/rules', { signal })
  return rules.parse(raw).rules ?? []
}
