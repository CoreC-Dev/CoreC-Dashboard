import { ClipboardList } from 'lucide-react'
import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getActiveConnection } from '@/api/activeConnection'
import { AiTaskPanel } from '@/components/ai/AiTaskPanel'
import { Button } from '@/components/ui/button'
import { createRequestId } from '@/lib/randomId'
import type { AiTaskRequest } from '@/types/aiTask'

/** The relative window becomes immutable when the operator starts the recap. */
export function AlertBriefingAction() {
  const { t } = useTranslation()
  const selectId = useId()
  const [minutes, setMinutes] = useState('60')
  const [request, setRequest] = useState<AiTaskRequest | null>(null)
  const [open, setOpen] = useState(false)
  const start = () => {
    const connection = getActiveConnection()
    if (!connection) return
    const until = new Date()
    setRequest({
      taskId: `briefing-${createRequestId()}`,
      kind: 'briefing',
      evidenceOnly: true,
      instanceId: connection.instanceId,
      connectionId: connection.baseUrl,
      target: { kind: 'alert', name: 'all' },
      window: {
        since: new Date(until.getTime() - Number(minutes) * 60_000).toISOString(),
        until: until.toISOString(),
      },
      createdAt: until.toISOString(),
    })
    setOpen(true)
  }

  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={selectId} className="text-xs text-muted-foreground">
          {t('aiTask.briefWindow')}
        </label>
        <select
          id={selectId}
          value={minutes}
          onChange={(event) => setMinutes(event.target.value)}
          className="h-8 rounded-md border border-input bg-background px-2 text-xs"
        >
          <option value="15">{t('aiTask.briefLast15m')}</option>
          <option value="60">{t('aiTask.briefLast1h')}</option>
          <option value="1440">{t('aiTask.briefLast24h')}</option>
        </select>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!getActiveConnection()}
          onClick={start}
        >
          <ClipboardList aria-hidden="true" className="mr-1.5 h-3.5 w-3.5" />
          {t('aiBrief.start')}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">{t('aiBrief.scope')}</p>
      {request ? (
        <AiTaskPanel
          key={request.taskId}
          open={open}
          onOpenChange={setOpen}
          request={request}
          title={t('aiTask.briefTitle')}
        />
      ) : null}
    </div>
  )
}
