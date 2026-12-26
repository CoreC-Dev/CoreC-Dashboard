import { Send } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { type AiTaskEgressAuthorizer, useAiTask } from '@/contexts/AiTaskContext'
import { isDiagnosisSnapshotExpired } from '@/lib/aiTaskSnapshot'
import { type AiTaskRecord, MAX_FOLLOW_UPS } from '@/types/aiTask'

export function DiagnosisFollowUp({
  record,
  onRefresh,
  authorizeEgress,
}: {
  record: AiTaskRecord
  onRefresh: () => void
  authorizeEgress: AiTaskEgressAuthorizer
}) {
  const { t } = useTranslation()
  const { ask, cancel } = useAiTask()
  const [question, setQuestion] = useState('')
  const [pending, setPending] = useState(false)
  const [expired, setExpired] = useState(() => isDiagnosisSnapshotExpired(record.result))
  const followUpsLeft = Math.max(0, MAX_FOLLOW_UPS - record.followUps)

  const send = async (allowExpiredSnapshot = false) => {
    if (!question.trim() || pending || followUpsLeft <= 0) return
    setPending(true)
    try {
      const outcome = await ask(record.request.taskId, question, {
        allowExpiredSnapshot,
        authorizeEgress,
      })
      setExpired(outcome === 'snapshot-expired')
      if (outcome === 'answered') setQuestion('')
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="border-t p-3 space-y-2">
      {followUpsLeft > 0 || pending ? (
        <>
          <div className="flex gap-2">
            <Input
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
              placeholder={t('aiTask.followUpPlaceholder')}
              aria-label={t('aiTask.followUpPlaceholder')}
              disabled={pending}
              onKeyDown={(event) => {
                if (
                  event.key === 'Enter' &&
                  !event.nativeEvent.isComposing &&
                  event.nativeEvent.keyCode !== 229
                ) {
                  event.preventDefault()
                  void send()
                }
              }}
            />
            <Button
              size="sm"
              aria-label={t('aiTask.followUpSend')}
              disabled={pending || !question.trim()}
              onClick={() => void send()}
            >
              <Send className="w-4 h-4" />
            </Button>
          </div>
          {expired ? (
            <div className="rounded border border-amber-300 p-2 space-y-2" role="status">
              <p className="text-xs">{t('aiTask.followUpExpired')}</p>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  disabled={pending || !question.trim()}
                  onClick={() => void send(true)}
                >
                  {t('aiTask.continueWithOldSnapshot')}
                </Button>
                <Button size="sm" variant="outline" disabled={pending} onClick={onRefresh}>
                  {t('aiTask.refreshDiagnosis')}
                </Button>
              </div>
            </div>
          ) : null}
          {pending ? (
            <div className="flex items-center gap-2 text-xs">
              {t('aiTask.followUpSending')}
              <Button size="sm" variant="outline" onClick={() => cancel(record.request.taskId)}>
                {t('common.cancel')}
              </Button>
            </div>
          ) : null}
        </>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">{t('aiTask.followUpExhausted')}</p>
          <Button size="sm" onClick={onRefresh}>
            {t('aiTask.refreshDiagnosis')}
          </Button>
        </>
      )}
      {record.followUpError ? (
        <p role="alert" className="text-xs text-destructive">
          {record.followUpError}
        </p>
      ) : null}
      <p className="text-xs text-muted-foreground">
        {t('aiTask.followUpLeft', { count: followUpsLeft })}
      </p>
    </div>
  )
}
