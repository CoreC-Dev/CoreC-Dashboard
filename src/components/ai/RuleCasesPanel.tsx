import { useTranslation } from 'react-i18next'
import { getActiveConnection } from '@/api/activeConnection'
import { AiTaskPanel } from '@/components/ai/AiTaskPanel'

export function RuleCasesPanel({
  open,
  onOpenChange,
  taskId,
  name,
  match,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  taskId: string
  name: string
  match: string
}) {
  const { t } = useTranslation()
  const connection = getActiveConnection()
  if (!open || !connection) return null
  return (
    <AiTaskPanel
      open={open}
      onOpenChange={onOpenChange}
      title={t('aiTask.ruleCasesTitle', { name: name || t('aiTask.newRule') })}
      request={{
        taskId,
        kind: 'rule-cases',
        instanceId: connection.instanceId,
        connectionId: connection.baseUrl,
        target: { kind: 'rule', name: name.trim() || 'draft' },
        instruction: match.slice(0, 2000),
        createdAt: new Date().toISOString(),
      }}
    />
  )
}
