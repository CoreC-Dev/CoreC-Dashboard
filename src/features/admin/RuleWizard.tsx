// Rule drafts preserve the source representation of fields the operator did not change.

import type React from 'react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useParams } from 'react-router-dom'
import { RulePlayground } from '@/components/admin/RulePlayground'
import { RuleCasesPanel } from '@/components/ai/RuleCasesPanel'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { ExprValidationMessages } from '@/components/wizard/ExprValidationMessages'
import { MatchExpressionChips } from '@/components/wizard/MatchExpressionChips'
import { NoTransportsNotice } from '@/components/wizard/NoTransportsNotice'
import { WizardDialog, type WizardStep } from '@/components/wizard/Wizard'
import { WizardContextValidationBanner } from '@/components/wizard/WizardContextValidationBanner'
import {
  ACTION_META,
  flowDefaults,
  MATCH_TEMPLATES,
  PLAYGROUND_DEFAULTS,
} from '@/features/admin/ruleWizardMeta'
import { useTransportNames } from '@/hooks/useConfigValidation'
import { useResetOnOpen } from '@/hooks/useResetOnOpen'
import { cn } from '@/lib/cn'
import { dumpConfigYaml, upsertRule as withRule } from '@/lib/configYaml'
import { validateRuleInContext } from '@/lib/entityValidation'
import { instancePaths } from '@/lib/instancePaths'
import { createRequestId } from '@/lib/randomId'
import { ruleOutlets, stopsWithoutOutlet } from '@/lib/ruleDependencies'
import { validateRuleExpression } from '@/lib/ruleExprValidator'
import { validateTransformExpression } from '@/lib/transformExprValidator'
import { isRuleDraftDirty } from '@/lib/wizardDirty'
import { useConfigStore } from '@/stores/configStore'
import type { RuleAction, RuleConfig } from '@/types/config'

export interface RuleWizardProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  existingRule?: RuleConfig
  disabledRules?: string[]
  onSaved?: () => void
}

export const RuleWizard: React.FC<RuleWizardProps> = ({
  open,
  onOpenChange,
  existingRule,
  disabledRules,
  onSaved,
}) => {
  const { t } = useTranslation()
  const upsertRule = useConfigStore((s) => s.upsertRule)
  const isRuleNameUnique = useConfigStore((s) => s.isRuleNameUnique)
  const workingConfig = useConfigStore((s) => s.workingConfig)
  const transportNames = useTransportNames()
  const isEdit = !!existingRule
  const { id } = useParams<{ id: string }>()
  const transportsPath = instancePaths(id)?.transports

  const [ruleName, setRuleName] = useState(existingRule?.name ?? '')
  const [match, setMatch] = useState(existingRule?.match ?? 'ALL')
  const initialPriority = existingRule ? (existingRule.priority ?? 0) : 100
  const [priority, setPriority] = useState(initialPriority)
  const [action, setAction] = useState<RuleAction>(
    (existingRule?.action as RuleAction) ?? 'forward',
  )
  const [targets, setTargets] = useState<string[]>(existingRule ? ruleOutlets(existingRule) : [])
  // Transform config
  const [transformExpr, setTransformExpr] = useState(existingRule?.transform?.expression ?? '')
  const [tagRename, setTagRename] = useState(existingRule?.transform?.['tag-rename'] ?? '')
  // Continue flag: keep evaluating after this rule matches
  const [continueFlag, setContinueFlag] = useState(existingRule?.continue ?? false)
  const [currentStep, setCurrentStep] = useState(0)
  const [casesOpen, setCasesOpen] = useState(false)
  const [casesTaskId, setCasesTaskId] = useState(() => `rule-cases-${createRequestId()}`)

  // Reset on open
  useResetOnOpen(open, () => {
    setRuleName(existingRule?.name ?? '')
    setMatch(existingRule?.match ?? 'ALL')
    setPriority(initialPriority)
    setAction((existingRule?.action as RuleAction) ?? 'forward')
    setTargets(existingRule ? ruleOutlets(existingRule) : [])
    setTransformExpr(existingRule?.transform?.expression ?? '')
    setTagRename(existingRule?.transform?.['tag-rename'] ?? '')
    setContinueFlag(existingRule?.continue ?? false)
    setCurrentStep(0)
  })

  const actionMeta = ACTION_META.find((m) => m.action === action)
  const needsTargetStep = actionMeta?.needsTarget !== 'none'
  const required = actionMeta?.needsTarget === 'multi'
  const syntax = validateRuleExpression(match)

  const draft = useMemo((): RuleConfig => {
    const rule = {
      ...existingRule,
      name: existingRule?.name ?? ruleName.trim(),
      match: existingRule?.match === match ? match : match.trim(),
      action,
    }
    if (!existingRule || priority !== initialPriority) rule.priority = priority
    const original = existingRule ? ruleOutlets(existingRule) : []
    if (
      action !== existingRule?.action ||
      original.length !== targets.length ||
      targets.some((v, i) => original[i] !== v)
    ) {
      delete rule.target
      delete rule.targets
      if (action !== 'drop' && targets.length) {
        if (action !== 'mirror' && targets.length === 1) rule.target = targets[0]
        else rule.targets = targets
      }
    }
    if (action === 'transform') {
      const transform = { ...existingRule?.transform, expression: transformExpr }
      if (tagRename !== (existingRule?.transform?.['tag-rename'] ?? '')) {
        if (tagRename) transform['tag-rename'] = tagRename
        else delete transform['tag-rename']
      }
      rule.transform = transform
    } else if (action !== existingRule?.action) delete rule.transform
    if (action === 'drop' || !continueFlag) {
      if (rule.continue) delete rule.continue
    } else rule.continue = true
    return rule
  }, [
    existingRule,
    ruleName,
    match,
    action,
    priority,
    initialPriority,
    targets,
    transformExpr,
    tagRename,
    continueFlag,
  ])

  const previewYaml = useMemo(
    () => dumpConfigYaml({ rules: [{ ...draft, name: draft.name || '<rule-name>' }] }),
    [draft],
  )

  // Merges the rule into working config to catch cross-entity issues
  // (e.g., forward target references nonexistent transport).
  const contextValidation = useMemo(() => {
    if (!ruleName.trim() || !match.trim()) return null
    return validateRuleInContext(workingConfig, draft)
  }, [draft, ruleName, match, workingConfig])

  const hasContextErrors = contextValidation !== null && !contextValidation.valid

  const step0Valid = useMemo(() => {
    if (!ruleName.trim()) return false
    if (!isEdit && !isRuleNameUnique(ruleName.trim())) return false
    return syntax.valid
  }, [ruleName, syntax.valid, isEdit, isRuleNameUnique])

  const step2Valid = required
    ? targets.length > 0
    : action !== 'transform' || !!transformExpr.trim()

  const handleFinish = () => {
    if (!step0Valid || !step2Valid || hasContextErrors) return
    const ok = upsertRule(draft)
    if (ok) {
      onOpenChange(false)
      onSaved?.()
    }
  }

  const toggleTarget = (name: string) => {
    setTargets((prev) => (prev.includes(name) ? prev.filter((n) => n !== name) : [...prev, name]))
  }

  const steps: WizardStep[] = [
    {
      id: 'basics',
      title: t('ruleWizard.stepBasics'),
      subtitle: t('ruleWizard.stepBasicsDesc'),
      canProceed: () => step0Valid,
      render: () => (
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="rule-name">
              {t('ruleWizard.ruleName')}
              <span className="text-destructive"> *</span>
            </Label>
            <Input
              id="rule-name"
              value={ruleName}
              onChange={(e) => setRuleName(e.target.value)}
              placeholder="forward-to-cloud"
              disabled={isEdit}
            />
            {!isEdit && ruleName && !isRuleNameUnique(ruleName) && (
              <p className="text-xs text-destructive">{t('ruleWizard.nameExists')}</p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="rule-match">
              {t('ruleWizard.matchExpression')}
              <span className="text-destructive"> *</span>
            </Label>
            <Textarea
              id="rule-match"
              aria-invalid={!syntax.valid}
              aria-describedby="rule-match-validation"
              value={match}
              onChange={(e) => setMatch(e.target.value)}
              placeholder='driver == "plc-modbus" && value > 50'
              rows={3}
              className="font-mono text-xs"
            />
            <div className="flex flex-wrap gap-1.5">
              {MATCH_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.value}
                  type="button"
                  onClick={() => setMatch(tpl.value)}
                  className="text-xs px-2 py-0.5 rounded border border-border hover:bg-accent font-mono text-muted-foreground hover:text-foreground transition-colors"
                >
                  {tpl.label}
                </button>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">{t('ruleWizard.matchHelp')}</p>
            {/* Quick-insert chips for configured driver/tag names */}
            <MatchExpressionChips match={match} onInsert={setMatch} />
            <div id="rule-match-validation" aria-live="polite">
              <ExprValidationMessages result={syntax} variant="icon" />
            </div>
            {/* Offline playground: trial-run the expression against a sample
                point in a scratch engine — never touches the rule set. */}
            <RulePlayground match={match} defaults={PLAYGROUND_DEFAULTS} />
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setCasesTaskId(`rule-cases-${createRequestId()}`)
                setCasesOpen(true)
              }}
            >
              {t('aiTask.generateRuleCases')}
            </Button>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="rule-priority">{t('ruleWizard.priority')}</Label>
            <Input
              id="rule-priority"
              type="number"
              value={priority}
              onChange={(e) => setPriority(Number(e.target.value))}
              min={0}
              className="w-24"
            />
            <p className="text-xs text-muted-foreground">{t('ruleWizard.priorityHelp')}</p>
          </div>
        </div>
      ),
    },
    {
      id: 'action',
      title: t('ruleWizard.stepAction'),
      subtitle: t('ruleWizard.stepActionDesc'),
      canProceed: () => true,
      render: () => (
        <div className="space-y-2">
          {ACTION_META.map((meta) => (
            <label
              key={meta.action}
              htmlFor={`action-${meta.action}`}
              className={cn(
                'flex items-center gap-3 rounded-lg border p-3 cursor-pointer transition-colors',
                action === meta.action
                  ? 'border-primary bg-primary/5 ring-1 ring-primary/30'
                  : 'border-border hover:border-primary/40 hover:bg-accent/30',
              )}
            >
              <input
                type="radio"
                id={`action-${meta.action}`}
                name="rule-action"
                value={meta.action}
                checked={action === meta.action}
                onChange={() => setAction(meta.action)}
                className="h-4 w-4"
              />
              <span className="text-primary">{meta.icon}</span>
              <div className="flex-1">
                <div className="text-sm font-medium">{t(meta.labelKey)}</div>
                <p className="text-xs text-muted-foreground">{t(meta.descKey)}</p>
              </div>
            </label>
          ))}
          <div className="flex items-center gap-2 pt-2">
            <Checkbox
              id="wizard-continue"
              checked={action !== 'drop' && continueFlag}
              onCheckedChange={(v) => setContinueFlag(v === true)}
              disabled={action === 'drop'}
            />
            <label htmlFor="wizard-continue" className="text-sm font-medium cursor-pointer">
              {t('rules.edit.continue')}
            </label>
          </div>
          <p className="text-xs text-muted-foreground pl-6">{t('rules.edit.continueHint')}</p>
        </div>
      ),
    },
  ]

  // Conditionally add the target step when needed
  if (needsTargetStep) {
    steps.push({
      id: 'target',
      title: t('ruleWizard.stepTarget'),
      subtitle:
        actionMeta?.needsTarget === 'transform'
          ? t('ruleWizard.stepTransformDesc')
          : t('ruleWizard.stepTargetDesc'),
      canProceed: () => step2Valid,
      render: () => {
        return (
          <div className="space-y-4">
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">
                {t('ruleWizard.targetTransports')} {required ? '*' : t('ruleFlow.optional')}
              </legend>
              {transportNames.length === 0 && required && (
                <NoTransportsNotice to={transportsPath} />
              )}
              {[...new Set([...transportNames, ...targets])].map((name) => (
                <label
                  key={name}
                  htmlFor={`tgt-${name}`}
                  className="flex items-center gap-2.5 cursor-pointer rounded px-2 py-1.5 hover:bg-accent/40"
                >
                  <Checkbox
                    id={`tgt-${name}`}
                    checked={targets.includes(name)}
                    onCheckedChange={() => toggleTarget(name)}
                  />
                  <span className="text-xs font-mono break-all">
                    {name} {!transportNames.includes(name) && t('ruleFlow.missing')}
                  </span>
                </label>
              ))}
              {targets.length > 0 && (
                <p className="text-xs text-muted-foreground">
                  {t('ruleWizard.selectedCount', { count: targets.length })}
                </p>
              )}
              {stopsWithoutOutlet(draft) && (
                <p
                  role="status"
                  className="rounded border border-destructive p-2 text-xs font-medium text-destructive"
                >
                  {t('ruleFlow.terminal')}
                </p>
              )}
            </fieldset>
            {action === 'transform' && (
              <div className="space-y-4">
                <div className="space-y-1.5">
                  <Label htmlFor="rule-transform">
                    {t('ruleWizard.transformExpression')}
                    <span className="text-destructive"> *</span>
                  </Label>
                  <Input
                    id="rule-transform"
                    value={transformExpr}
                    onChange={(e) => setTransformExpr(e.target.value)}
                    placeholder="value * 1.8 + 32"
                    className="font-mono text-xs"
                  />
                  <p className="text-xs text-muted-foreground">
                    {t('ruleWizard.transformExprHelp')}
                  </p>
                  {/* Live transform expression validation */}
                  <ExprValidationMessages
                    result={validateTransformExpression(transformExpr)}
                    variant="icon"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="rule-rename">{t('ruleWizard.tagRename')}</Label>
                  <Input
                    id="rule-rename"
                    value={tagRename}
                    onChange={(e) => setTagRename(e.target.value)}
                    placeholder="temperature_f"
                    className="font-mono text-xs"
                  />
                  <p className="text-xs text-muted-foreground">{t('ruleWizard.tagRenameHelp')}</p>
                </div>
              </div>
            )}
          </div>
        )
      },
    })
  }

  // Always add the preview step (last)
  steps.push({
    id: 'preview',
    title: t('ruleWizard.stepPreview'),
    subtitle: t('ruleWizard.stepPreviewDesc'),
    render: () => (
      <div className="space-y-2">
        {stopsWithoutOutlet(draft) && (
          <p
            role="status"
            className="rounded border border-destructive p-2 text-sm font-medium text-destructive"
          >
            {t('ruleFlow.terminal')}
          </p>
        )}
        <RulePlayground
          defaults={flowDefaults(workingConfig)}
          flow={{ config: withRule(workingConfig ?? {}, draft), disabled: disabledRules }}
        />
        <div className="rounded-md border bg-muted/20 overflow-auto max-h-[200px]">
          <pre className="text-xs font-mono p-3 leading-relaxed">{previewYaml}</pre>
        </div>
        {contextValidation && (
          <WizardContextValidationBanner contextValidation={contextValidation} />
        )}
      </div>
    ),
  })

  return (
    <>
      <RuleCasesPanel
        open={open && casesOpen}
        onOpenChange={setCasesOpen}
        taskId={casesTaskId}
        name={ruleName}
        match={match}
      />
      <WizardDialog
        open={open}
        onOpenChange={onOpenChange}
        steps={steps}
        current={currentStep}
        onNext={(idx) => setCurrentStep(idx)}
        onPrevious={(idx) => setCurrentStep(idx)}
        onFinish={handleFinish}
        canFinish={!hasContextErrors}
        // A draft with unsaved input confirms before the wizard closes.
        isDirty={() =>
          isRuleDraftDirty({
            currentStep,
            isEdit,
            existing: existingRule,
            ruleName,
            match,
            priority,
            action,
            target: draft.target ?? '',
            targets: draft.targets ?? [],
            transformExpr,
            tagRename,
            continueFlag,
          })
        }
        dialogTitle={isEdit ? t('ruleWizard.editTitle') : t('ruleWizard.createTitle')}
        previewNode={
          <pre className="text-xs font-mono whitespace-pre-wrap text-muted-foreground">
            {previewYaml}
          </pre>
        }
      />
    </>
  )
}
