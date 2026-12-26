import { useMutation } from '@tanstack/react-query'
import { getConnectionGeneration } from '@/api/activeConnection'
import { ApiError } from '@/api/client'
import * as api from '@/api/endpoints'
import type { DriverTestRequest } from '@/types/api'

interface ConfirmedTarget {
  name: string
  type: string
  endpoint?: string
  targetId?: string
  generation: number
}

// Probes must not queue offline and run against a later connection.
export function useTransportTest() {
  return useMutation({
    retry: false,
    networkMode: 'always',
    mutationFn: async (target: ConfirmedTarget) => {
      if (target.generation !== getConnectionGeneration())
        throw new ApiError(409, 'Connection changed')
      if (!target.targetId) {
        if (target.type === 'notify') throw new ApiError(409, 'Unconfirmed receiver')
        const current = await api.getTransport(target.name)
        if (
          target.generation !== getConnectionGeneration() ||
          current.name !== target.name ||
          current.type !== target.type ||
          current.endpoint !== target.endpoint ||
          current.test_target_id
        )
          throw new ApiError(409, 'Transport changed')
      }
      return api.testTransport(target.name, target.targetId)
    },
  })
}

export function useDriverTest() {
  return useMutation({
    retry: false,
    networkMode: 'always',
    mutationFn: (req: DriverTestRequest & { generation?: number }) => {
      if (req.generation !== undefined && req.generation !== getConnectionGeneration()) {
        throw new ApiError(409, 'Connection changed')
      }
      return api.postDriverTest(req.type, req.settings, req.name)
    },
  })
}
