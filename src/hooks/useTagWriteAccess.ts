import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { canAddress, loadDestinations } from '@/api/writePreview'
import { captureWriteTarget } from '@/api/writeTarget'
import { tagKey } from '@/lib/tagExplorer'
import { WriteFailure, writeErrorMessage } from '@/lib/writeValidation'
import { useConnectionStore } from '@/stores/connectionStore'
import type { DataPoint, DriverStatus } from '@/types/models'

/** Read-only by default. Resolve only the expanded driver's inventory, never one request per row. */
export function useTagWriteAccess(
  instanceId: string | undefined,
  point: DataPoint | undefined,
  drivers: DriverStatus[],
  complete: boolean,
) {
  const { t } = useTranslation()
  const connected = useConnectionStore((state) => state.isConnected)
  const matches = drivers.filter((driver) => driver.name === point?.driver)
  const driver = matches.length === 1 ? matches[0] : undefined
  const canCheck = !!(connected && instanceId && complete && point && driver && canAddress(driver))
  const ambiguous = !!point?.device !== (driver?.write_route === 'device-tag')
  const query = useQuery({
    queryKey: ['tags', 'write-access', instanceId, point?.driver],
    enabled: canCheck && !ambiguous,
    retry: false,
    staleTime: 0,
    queryFn: async ({ signal }) => {
      const target = captureWriteTarget(signal)
      if (!point || target.instanceId !== instanceId)
        throw new WriteFailure('unsent', 'targetChanged')
      return loadDestinations(target, point.driver)
    },
  })
  if (!point || !complete || !connected || !instanceId || !driver) return t('tags.unverified')
  if (driver.can_write === false || driver.write_route === 'none') return t('tags.readOnly')
  if (!canCheck) return t('tags.unverified')
  if (ambiguous) return t('tags.ambiguous')
  if (query.isError) return writeErrorMessage(query.error, t)
  if (query.isFetching || !query.data) return t('tags.verifying')
  const options = query.data.filter((option) => tagKey(option) === tagKey(point))
  if (options.length !== 1) return t('tags.readOnly')
  const [destination] = options
  if (
    destination.route !== driver.write_route ||
    destination.type !== point.type ||
    !destination.current
  )
    return t('tags.ambiguous')
  return null
}
