import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation } from 'react-router-dom'
import { DiffPreview } from '@/components/admin/ConfigCenterYaml'
import { receiptFor } from '@/components/ai/configReviewStage'
import { Button } from '@/components/ui/button'
import { computeLcsDiff } from '@/lib/yamlDiff'
import { useConfigStore } from '@/stores/configStore'

/** Use the exact candidate from the shared form preview, never the parallel YAML editor. */
export function ConfigReviewDraft({
  beforeYaml,
  afterYaml,
  open,
  editorDirty,
}: {
  beforeYaml: string | null
  afterYaml: string
  open: () => void
  editorDirty: boolean
}) {
  const { t } = useTranslation()
  const { state } = useLocation()
  const receipt = useConfigStore(receiptFor)
  const visible = !!state?.configReview && receipt?.id === state.configReview
  const lines = useMemo(
    () => (visible && beforeYaml !== null ? computeLcsDiff(beforeYaml, afterYaml) : []),
    [visible, beforeYaml, afterYaml],
  )
  if (!state?.configReview) return null
  if (!visible || !receipt) return <p role="status">{t('configReview.noReceipt')}</p>
  return (
    <section className="space-y-3 rounded-lg border p-4 text-sm [overflow-wrap:anywhere]">
      <h2 className="font-semibold">{t('configReview.whole')}</h2>
      <p>
        {t('configReview.existing')}: {receipt.existing.join(', ') || t('configReview.none')}
      </p>
      <p>
        {t('configReview.added')}: {receipt.added.join(', ')}
      </p>
      {editorDirty && <p>{t('configReview.separateYaml')}</p>}
      <DraftDiff beforeYaml={beforeYaml} lines={lines} />
      <p className="text-xs text-muted-foreground">{t('configReview.limit')}</p>
      <Button type="button" className="h-auto py-2 whitespace-normal" onClick={open}>
        {t('configReview.preview')}
      </Button>
    </section>
  )
}

function DraftDiff({
  beforeYaml,
  lines,
}: {
  beforeYaml: string | null
  lines: ReturnType<typeof computeLcsDiff>
}) {
  const [expanded, setExpanded] = useState(true)
  return (
    <DiffPreview
      lastSubmittedYaml={beforeYaml}
      diffOpen={expanded}
      onToggleDiff={() => setExpanded(!expanded)}
      diffLines={lines}
      hasDiffChanges={lines.some((line) => line.type !== 'equal')}
    />
  )
}
