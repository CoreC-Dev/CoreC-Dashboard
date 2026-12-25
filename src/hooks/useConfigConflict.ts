import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { ApiError } from '@/api/client'
import { getConfigsRaw } from '@/api/endpoints'

export function isConfigConflict(error: unknown) {
  return error instanceof ApiError && error.status === 412
}

/** A conflict read is for comparison only. Never seed a draft or retry a write from it. */
export function useConfigConflict({ error, submittedAt }: { error: unknown; submittedAt: number }) {
  const { t } = useTranslation()
  const conflict = isConfigConflict(error)
  const latest = useQuery({
    queryKey: ['configConflictPreview', conflict ? submittedAt : null],
    queryFn: () => getConfigsRaw(),
    enabled: conflict,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  })
  const yaml = conflict && latest.isSuccess && !latest.isFetching ? latest.data : undefined
  return {
    active: conflict,
    yaml,
    message: t(yaml ? 'configCenter.conflictDiff' : 'configCenter.conflict'),
  }
}
