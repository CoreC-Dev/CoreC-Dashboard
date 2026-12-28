import { z } from 'zod'

// ConfigProjection is the server's secret-free configuration view. Secrets are
// replaced by placeholders and named in redacted; structure (settings, tags,
// transport parameters, rule expressions) is preserved. Parsed at the boundary
// so a shape change fails loudly instead of reaching a model as partial data.
const projectionTagSchema = z.object({
  name: z.string(),
  address: z.string().optional(),
  type: z.string().optional(),
  group: z.string().optional(),
  interval: z.string().optional(),
  scale: z.number().optional(),
  offset: z.number().optional(),
  deadband: z.number().optional(),
  protect: z.string().optional(),
})

const projectionDriverSchema = z.object({
  name: z.string(),
  type: z.string(),
  settings: z.record(z.string(), z.unknown()).optional(),
  tags: z.array(projectionTagSchema).optional(),
})

const projectionTransportSchema = z.object({
  name: z.string(),
  type: z.string(),
  settings: z.record(z.string(), z.unknown()).optional(),
  batch_size: z.number().optional(),
  flush_interval: z.string().optional(),
  retry_count: z.number().optional(),
  fallback: z.string().optional(),
})

const projectionRuleSchema = z.object({
  name: z.string(),
  match: z.string(),
  action: z.string(),
  target: z.string().optional(),
  targets: z.array(z.string()).optional(),
  priority: z.number().optional(),
  continue: z.boolean().optional(),
  transform: z.object({ expression: z.string(), tag_rename: z.string().optional() }).optional(),
})

export const configProjectionSchema = z.object({
  schema_version: z.string(),
  captured_at: z.string(),
  config_digest: z.string(),
  scope: z.string(),
  redacted: z.array(z.string()),
  global: z
    .object({
      log_level: z.string().optional(),
      log_format: z.string().optional(),
      node: z.object({ id: z.string().optional(), role: z.string().optional() }).optional(),
      api: z
        .object({
          listen: z.string().optional(),
          secret_set: z.boolean().optional(),
          allowed_origins: z.array(z.string()).optional(),
          tls_enabled: z.boolean().optional(),
        })
        .optional(),
      engine: z
        .object({
          data_bus_size: z.number().optional(),
          spread_reads: z.boolean().optional(),
          priority_reserve: z.number().int().nonnegative().optional(),
          workers: z.number().optional(),
          default_tag_interval: z.string().optional(),
          stale_threshold: z.string().optional(),
          write_retry_count: z.number().optional(),
        })
        .optional(),
    })
    .optional(),
  drivers: z.array(projectionDriverSchema).optional(),
  transports: z.array(projectionTransportSchema).optional(),
  rules: z.array(projectionRuleSchema).optional(),
})

export type ConfigProjection = z.infer<typeof configProjectionSchema>
