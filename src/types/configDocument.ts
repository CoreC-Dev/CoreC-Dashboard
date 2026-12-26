import { z } from 'zod'

export const validateConfigResponseSchema = z.object({
  valid: z.boolean(),
  error: z.string().optional(),
  warnings: z.array(z.string()).nullish(),
  restart_required: z.array(z.string()).nullish(),
  env_materialization: z.boolean().optional(),
})
export type ValidateConfigResponse = z.infer<typeof validateConfigResponseSchema>

export interface ConfigReceipt {
  etag?: string
  apply?: 'applied' | 'runtime-only' | 'not-applied'
  persistence?: 'saved' | 'failed' | 'no-path' | 'runtime-only' | 'loaded'
  backup?: 'created' | 'failed' | 'not-needed' | 'skipped'
  backupName?: string
  restart?: string[]
}

export interface ConfigMetadata {
  capabilities: string[]
  env: 'references' | 'none' | 'unknown'
  receipt?: ConfigReceipt
}

export interface ServerConfigSnapshot {
  yaml: string
  etag?: string
  metadata?: ConfigMetadata
}

export interface ConfigUpdate {
  path?: string
  payload: string
  ifMatch?: string
  allow_env_materialization?: true
}

export interface ConfigPatch {
  'log-level'?: string
  'log-format'?: string
  'stale-threshold'?: string
  ifMatch: string
}

export interface ConfigRestore {
  name: string
  ifMatch: string
  /** Older callers may omit this; the Dashboard refuses to dispatch without it. */
  backupSHA256?: string
}
