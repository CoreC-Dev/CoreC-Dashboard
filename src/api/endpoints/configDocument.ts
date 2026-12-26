import { ApiError, apiRequest } from '@/api/client'
import {
  type ConfigMetadata,
  type ConfigPatch,
  type ConfigReceipt,
  type ConfigUpdate,
  type ValidateConfigResponse,
  validateConfigResponseSchema,
} from '@/types/configDocument'

/** One exact strong validator. Never turn an invalid condition into an unconditional write. */
export function matchHeader(etag: string) {
  if (!/^"[!#-~]+"$/.test(etag)) throw new ApiError(428, 'Expected one strong config ETag')
  return { 'If-Match': etag }
}

function field<T extends string>(value: string | null, ...allowed: T[]): T | undefined {
  return allowed.find((s) => value === s)
}

function list(value: string | null) {
  return (
    value
      ?.split(',')
      .map((value) => value.trim())
      .filter(Boolean) ?? []
  )
}

export function readConfigReceipt(headers: Headers): ConfigReceipt | undefined {
  const etag = headers.get('ETag') ?? undefined
  const apply = field(headers.get('X-Config-Apply'), 'applied', 'runtime-only', 'not-applied')
  const persistence = field(
    headers.get('X-Config-Persistence'),
    'saved',
    'failed',
    'no-path',
    'runtime-only',
    'loaded',
  )
  const backup = field(headers.get('X-Config-Backup'), 'created', 'failed', 'not-needed', 'skipped')
  const name = headers.get('X-Config-Backup-Name')
  const restart = headers.get('X-Config-Restart')
  if (!etag && !apply && !persistence && !backup && !restart) return undefined
  return {
    etag,
    apply,
    persistence,
    backup,
    backupName: backup === 'created' && name && /^\d+\.yaml$/.test(name) ? name : undefined,
    restart: restart === 'none' ? [] : restart ? list(restart) : undefined,
  }
}

/** Editor source can contain secrets. Bind response metadata to these exact bytes. */
export async function getConfigsRaw(
  onVersion?: (etag?: string, metadata?: ConfigMetadata) => void,
) {
  const yaml = await apiRequest<unknown>('/configs/raw?source=1', {
    headers: { Accept: 'application/yaml' },
    cache: 'no-store',
    onHeaders: (headers) => {
      const receipt = readConfigReceipt(headers)
      const etag = receipt?.etag
      if (etag !== undefined) matchHeader(etag)
      onVersion?.(etag, {
        capabilities: list(headers.get('X-Config-Capabilities')),
        env: field(headers.get('X-Config-Env'), 'references', 'none') ?? 'unknown',
        receipt: receipt?.apply || receipt?.persistence ? receipt : undefined,
      })
    },
  })
  if (typeof yaml !== 'string') throw new ApiError(502, 'Expected config YAML')
  return yaml
}

async function writeConfig(method: 'PUT' | 'PATCH' | 'POST', ifMatch?: string, data?: object) {
  let receipt: ConfigReceipt | undefined
  await apiRequest<void>(method === 'POST' ? '/configs/persist' : '/configs', {
    method,
    headers: method === 'PUT' && ifMatch === undefined ? undefined : matchHeader(ifMatch ?? ''),
    body: data && JSON.stringify(data),
    onHeaders: (headers) => {
      receipt = readConfigReceipt(headers)
    },
  })
  return receipt
}

export const updateConfigs = ({ ifMatch, ...data }: ConfigUpdate) =>
  writeConfig('PUT', ifMatch, data)
export const patchConfigs = ({ ifMatch, ...data }: ConfigPatch) =>
  writeConfig('PATCH', ifMatch, data)
export const persistConfig = (ifMatch: string) => writeConfig('POST', ifMatch)

export async function validateConfigs(
  payload: string,
  ifMatch?: string,
): Promise<ValidateConfigResponse> {
  try {
    const res = await apiRequest<unknown>('/configs/validate', {
      method: 'POST',
      headers: ifMatch === undefined ? undefined : matchHeader(ifMatch),
      body: JSON.stringify({ payload }),
    })
    return validateConfigResponseSchema.parse(res)
  } catch (error) {
    if (error instanceof ApiError && error.status === 400) {
      try {
        const result = validateConfigResponseSchema.parse(JSON.parse(error.body))
        if (!result.valid) return result
      } catch {
        // Malformed rejection: propagate the HTTP error, not a validation verdict.
      }
    }
    throw error
  }
}
