import { apiRequest } from '@/api/client'

/** Authenticated plaintext YAML. Keep the quoted revision with this document. */
export const getConfigsRaw = (onVersion?: (etag: string | undefined) => void) =>
  apiRequest<string>('/configs/raw', {
    headers: { Accept: 'application/yaml' },
    onHeaders: (headers) => onVersion?.(headers.get('ETag') ?? undefined),
  })

export async function updateConfigs({
  ifMatch,
  ...data
}: {
  path?: string
  payload?: string
  ifMatch?: string
}) {
  let version: string | undefined
  await apiRequest<void>('/configs', {
    method: 'PUT',
    headers: ifMatch === undefined ? undefined : { 'If-Match': ifMatch },
    body: JSON.stringify(data),
    onHeaders: (headers) => {
      version = headers.get('ETag') ?? undefined
    },
  })
  // A missing response tag must never downgrade a conditional draft to a blind write.
  return version ?? ifMatch
}
