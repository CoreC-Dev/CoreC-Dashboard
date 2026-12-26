import type { QueryClient } from '@tanstack/react-query'
import { getConnectionGeneration } from '@/api/activeConnection'
import { ApiError } from '@/api/client'
import * as api from '@/api/endpoints'
import type { ConfigReceipt, ServerConfigSnapshot } from '@/types/configDocument'

export async function readConfigSnapshot(): Promise<ServerConfigSnapshot> {
  const generation = getConnectionGeneration()
  const snapshot: ServerConfigSnapshot = { yaml: '' }
  snapshot.yaml = await api.getConfigsRaw((etag, metadata) => {
    snapshot.etag = etag
    snapshot.metadata = metadata
  })
  checkGeneration(generation)
  return snapshot
}

function checkGeneration(generation: number) {
  if (generation !== getConnectionGeneration()) throw new ApiError(0, 'Config target changed')
}

/** React Query can defer dispatch. Never retarget a queued operation or its result. */
export function configMutation<T extends object, R>(execute: (request: T) => Promise<R>) {
  return {
    retry: false,
    networkMode: 'always' as const,
    mutationFn: async (request: T & { generation?: number }) => {
      const { generation = getConnectionGeneration(), ...data } = request
      checkGeneration(generation)
      const result = await execute(data as T)
      checkGeneration(generation)
      return result
    },
  }
}

/** Session-local fallback for older servers without a read-back receipt. */
export function recordReceipt(client: QueryClient, receipt?: ConfigReceipt) {
  client.setQueryData<ConfigReceipt>(['configReceipt'], receipt ?? {})
}
