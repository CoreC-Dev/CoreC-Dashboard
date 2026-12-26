import { useTranslation } from 'react-i18next'
import { Link, useParams } from 'react-router-dom'
import { writeRequestId } from '@/api/writeReceipts'
import { instancePaths } from '@/lib/instancePaths'
import type { WriteCommand } from '@/types/models'

export function WriteHistoryLink({ command }: { command?: WriteCommand }) {
  const { t } = useTranslation()
  const { id } = useParams<{ id: string }>()
  const paths = instancePaths(id)
  if (!paths) return null
  const params = new URLSearchParams({ section: 'writes' })
  if (command) {
    const request = writeRequestId(command)
    if (request) params.set('request_id', request)
    params.set('driver', command.driver)
    params.set('tag', command.tag)
    params.set('device', command.device ?? '')
  }
  return (
    <Link
      to={`${paths.diagnostics}?${params}`}
      className="font-medium text-primary hover:underline"
    >
      {t('write.viewHistory')}
    </Link>
  )
}
