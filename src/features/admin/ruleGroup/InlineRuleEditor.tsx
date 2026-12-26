import type React from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ExprValidationMessages } from '@/components/wizard/ExprValidationMessages'
import { MatchExpressionChips } from '@/components/wizard/MatchExpressionChips'
import { validateRuleExpression } from '@/lib/ruleExprValidator'
import type { RuleConfig } from '@/types/config'

export interface InlineRuleEditorProps {
  rule: RuleConfig
  isNew: boolean
  existingNames: string[]
  availableGroupNames: string[]
  currentGroupName: string
  onSave: (rule: RuleConfig) => void
  onCancel: () => void
}

/** Group members contribute predicates; only the referencing rule delivers data. */
export const InlineRuleEditor: React.FC<InlineRuleEditorProps> = ({
  rule,
  isNew,
  existingNames,
  availableGroupNames,
  currentGroupName,
  onSave,
  onCancel,
}) => {
  const { t } = useTranslation()
  const [draft, setDraft] = useState(rule)
  const nameUnique = !isNew || !existingNames.includes(draft.name.trim())
  const syntax = validateRuleExpression(draft.match)
  const invalidFields = !!(
    draft.target ||
    draft.targets?.length ||
    draft.transform ||
    draft.continue
  )
  const setMatch = (match: string) => setDraft({ ...draft, match })
  return (
    <div className="space-y-2 rounded-lg border border-primary/30 bg-primary/5 p-3 text-xs">
      <p>{t('ruleFlow.filters')}</p>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <label>
          {t('ruleGroup.ruleName')} *
          <Input
            value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            placeholder="sub-filter-temp"
            disabled={!isNew}
            className="h-7 font-mono text-xs"
          />
        </label>
        <label>
          {t('ruleGroup.rulePriority')}
          <Input
            type="number"
            value={draft.priority ?? 0}
            onChange={(e) => setDraft({ ...draft, priority: Number(e.target.value) })}
            className="h-7 w-20 font-mono text-xs"
          />
        </label>
      </div>
      {!nameUnique && <p className="text-destructive">{t('ruleGroup.ruleNameExists')}</p>}
      <label className="block">
        {t('ruleGroup.ruleMatch')} *
        <Input
          value={draft.match}
          onChange={(e) => setMatch(e.target.value)}
          placeholder='tag contains "temp" || value > 50'
          className="h-7 font-mono text-xs"
        />
      </label>
      <p className="text-muted-foreground">{t('ruleGroup.ruleMatchHelp')}</p>
      <MatchExpressionChips match={draft.match} onInsert={setMatch} />
      <ExprValidationMessages result={syntax} variant="prefix" />
      <div className="flex flex-wrap gap-1">
        {availableGroupNames
          .filter((n) => n !== currentGroupName)
          .map((name) => (
            <Button
              type="button"
              key={name}
              size="sm"
              variant="outline"
              onClick={() => setMatch(`SUB-RULE:${name}`)}
            >
              SUB-RULE:{name}
            </Button>
          ))}
      </div>
      {invalidFields && (
        <div className="text-destructive">
          <p>{t('ruleFlow.moveFields')}</p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              const { target, targets, continue: flag, transform, ...filter } = draft
              setDraft(filter)
            }}
          >
            {t('ruleFlow.clearFields')}
          </Button>
        </div>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="outline" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={!draft.name.trim() || !syntax.valid || !nameUnique || invalidFields}
          onClick={() =>
            onSave({
              ...draft,
              name: isNew ? draft.name.trim() : draft.name,
              match: draft.match.trim(),
            })
          }
        >
          {t('common.save')}
        </Button>
      </div>
    </div>
  )
}
