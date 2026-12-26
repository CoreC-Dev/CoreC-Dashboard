import { z } from 'zod'

const points = z.int().nonnegative()
const timestamp = z.iso.datetime({ offset: true })

export const deliverySchema = z.object({
  since: timestamp,
  fallback: z.string().optional(),
  enqueued: points,
  primary: points,
  fallback_attempted: points,
  fallback_delivered: points,
  buffered: points,
  replayed: points,
  dropped: points,
  events: z
    .array(
      z.object({
        at: timestamp,
        kind: z.enum([
          'primary_failed',
          'primary_recovered',
          'fallback_delivered',
          'fallback_failed',
          'buffered',
          'replayed',
          'dropped',
        ]),
        points,
      }),
    )
    .optional(),
})

export type Delivery = z.infer<typeof deliverySchema>

export const transportStatusSchema = z.object({
  name: z.string(),
  type: z.string(),
  state: z.number(),
  published: z.number(),
  failed: z.number(),
  received: z.number(),
  last_publish: z.string(),
  queue_size: z.number(),
  dropped_commands: z.number(),
  endpoint: z.string().optional(),
  test_target: z.string().optional(),
  test_target_id: z.string().optional(),
  delivery: deliverySchema.optional(),
})

export const transportTestSchema = z.object({
  ok: z.boolean(),
  outcome: z.enum(['sent', 'suppressed', 'accepted', 'rejected', 'unknown']).optional(),
  message: z.string().optional(),
})

export type TransportStatus = z.infer<typeof transportStatusSchema>

export const transportsListSchema = z.object({
  transports: z
    .array(transportStatusSchema)
    .nullable()
    .transform((rows) => rows ?? []),
})

export const transportStatsSchema = z.record(z.string(), transportStatusSchema)
