import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getActiveConnection, getConnectionGeneration } from '@/api/activeConnection'
import { AiTaskPanel } from '@/components/ai/AiTaskPanel'
import { RuleCasesBench, RuleCasesDirty } from '@/components/ai/RuleCasesBody'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { createRequestId } from '@/lib/randomId'
import type { AiTaskRequest } from '@/types/aiTask'

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  taskId: string
  name: string
  match: string
}

export function RuleCasesPanel(props: Props) {
  return props.open ? <RuleCasesSession key={props.taskId} {...props} /> : null
}

function RuleCasesSession({ onOpenChange, taskId, name, match }: Props) {
  const { t } = useTranslation()
  const [scope] = useState(() => {
    const site = getActiveConnection()
    return (
      site && {
        instanceId: site.instanceId,
        connectionId: site.baseUrl,
        generation: getConnectionGeneration(),
        rule: name.trim() || 'draft',
      }
    )
  })
  const [request, setRequest] = useState<AiTaskRequest>()
  const [dirty, setDirty] = useState(false)
  const [modelDirty, setModelDirty] = useState(false)
  const [discard, setDiscard] = useState<'model' | 'bench'>()
  const nextTask = useRef(taskId)
  const title = t('aiRules.title', { name: name || t('aiTask.newRule') })
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !request) {
          if (dirty) setDiscard('bench')
          else onOpenChange(false)
        }
      }}
    >
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{t('aiRules.scope')}</DialogDescription>
        </DialogHeader>
        {scope ? (
          <RuleCasesDirty.Provider value={setDirty}>
            <RuleCasesBench
              scope={scope}
              initialMatch={match}
              generate={(ruleExpression) => {
                setRequest({
                  taskId: nextTask.current,
                  kind: 'rule-cases',
                  instanceId: scope.instanceId,
                  connectionId: scope.connectionId,
                  target: { kind: 'rule', name: scope.rule },
                  ruleExpression,
                  createdAt: new Date().toISOString(),
                })
                nextTask.current = `rule-cases-${createRequestId()}`
              }}
            />
          </RuleCasesDirty.Provider>
        ) : (
          <p role="alert">{t('aiRules.stale')}</p>
        )}
        {request && (
          <RuleCasesDirty.Provider value={setModelDirty}>
            <AiTaskPanel
              open
              title={title}
              request={request}
              onOpenChange={(open) => {
                if (!open) {
                  if (modelDirty) setDiscard('model')
                  else setRequest(undefined)
                }
              }}
            />
          </RuleCasesDirty.Provider>
        )}
        <AlertDialog
          open={!!discard}
          onOpenChange={(open) => {
            if (!open) setDiscard(undefined)
          }}
        >
          <AlertDialogContent>
            <AlertDialogTitle>{t('aiRules.discard')}</AlertDialogTitle>
            <AlertDialogDescription>{t('aiRules.discardHelp')}</AlertDialogDescription>
            <AlertDialogFooter>
              <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                onClick={() => {
                  if (discard === 'model') setRequest(undefined)
                  else onOpenChange(false)
                }}
              >
                {t('common.discard')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  )
}
