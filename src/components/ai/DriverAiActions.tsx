import { Sparkles } from 'lucide-react'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getActiveConnection } from '@/api/activeConnection'
import { AiTaskPanel } from '@/components/ai/AiTaskPanel'
import { Button } from '@/components/ui/button'
import { createRequestId } from '@/lib/randomId'
import { useAiTaskStore } from '@/stores/aiTaskStore'
import type { AiTaskRequest } from '@/types/aiTask'

export function DriverAiActions({ name }: { name: string }) {
  const { t } = useTranslation()
  const requests = useRef<Partial<Record<'diagnose' | 'config-proposal', AiTaskRequest>>>({})
  const [request, setRequest] = useState<AiTaskRequest | null>(null)
  const openTask = (kind: 'diagnose' | 'config-proposal') => {
    const connection = getActiveConnection()
    if (!connection) return
    const previous = requests.current[kind]
    const state = previous ? useAiTaskStore.getState().tasks[previous.taskId]?.state : undefined
    const pinned =
      previous &&
      previous.instanceId === connection.instanceId &&
      previous.connectionId === connection.baseUrl &&
      previous.target.name === name &&
      (!state ||
        state === 'done' ||
        state === 'running' ||
        state === 'error' ||
        (useAiTaskStore.getState().tasks[previous.taskId]?.result && state === 'cancelled'))
        ? previous
        : {
            taskId: `${kind}-${createRequestId()}`,
            kind,
            instanceId: connection.instanceId,
            connectionId: connection.baseUrl,
            target: { kind: 'driver' as const, name },
            createdAt: new Date().toISOString(),
          }
    requests.current[kind] = pinned
    setRequest(pinned)
  }
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        className="h-8 text-xs"
        onClick={() => openTask('config-proposal')}
      >
        <Sparkles className="mr-1.5 h-3.5 w-3.5" />
        <span>{t('aiTask.proposeDriver')}</span>
      </Button>
      <Button
        variant="outline"
        size="sm"
        className="h-8 text-xs"
        onClick={() => openTask('diagnose')}
        title={t('aiTask.description')}
      >
        <Sparkles className="mr-1.5 h-3.5 w-3.5" />
        <span>{t('aiTask.diagnoseDriver')}</span>
      </Button>
      {request ? (
        <AiTaskPanel
          open
          onOpenChange={(open) => {
            if (!open) setRequest(null)
          }}
          request={request}
          title={t(request.kind === 'diagnose' ? 'aiTask.panelTitle' : 'aiTask.proposalTitle', {
            name,
          })}
        />
      ) : null}
    </>
  )
}
