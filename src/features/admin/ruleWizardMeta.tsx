/**
 * Static metadata for RuleWizard — action definitions and match DSL
 * quick-fill templates. Extracted to keep RuleWizard.tsx under the
 * 500-line size gate.
 */
import { ArrowRight, GitBranch, Plus, Trash2, Zap } from 'lucide-react'
import type React from 'react'
import { type CoreCConfig, DATA_TYPES, type RuleAction } from '@/types/config'

export interface ActionMeta {
  action: RuleAction
  labelKey: string
  icon: React.ReactNode
  descKey: string
  needsTarget: 'multi' | 'none' | 'transform' | 'optional'
}

export const ACTION_META: ActionMeta[] = [
  {
    action: 'forward',
    labelKey: 'ruleWizard.actionForward',
    icon: <ArrowRight className="h-4 w-4" />,
    descKey: 'ruleWizard.actionForwardDesc',
    needsTarget: 'multi',
  },
  {
    action: 'drop',
    labelKey: 'ruleWizard.actionDrop',
    icon: <Trash2 className="h-4 w-4" />,
    descKey: 'ruleWizard.actionDropDesc',
    needsTarget: 'none',
  },
  {
    action: 'alert',
    labelKey: 'ruleWizard.actionAlert',
    icon: <Zap className="h-4 w-4" />,
    descKey: 'ruleWizard.actionAlertDesc',
    needsTarget: 'optional',
  },
  {
    action: 'transform',
    labelKey: 'ruleWizard.actionTransform',
    icon: <GitBranch className="h-4 w-4" />,
    descKey: 'ruleWizard.actionTransformDesc',
    needsTarget: 'transform',
  },
  {
    action: 'mirror',
    labelKey: 'ruleWizard.actionMirror',
    icon: <Plus className="h-4 w-4" />,
    descKey: 'ruleWizard.actionMirrorDesc',
    needsTarget: 'multi',
  },
]

export const MATCH_TEMPLATES: { label: string; value: string }[] = [
  { label: 'ALL', value: 'ALL' },
  { label: 'driver == "plc-modbus"', value: 'driver == "plc-modbus"' },
  { label: 'tag contains "temp"', value: 'tag contains "temp"' },
  { label: 'value > 90', value: 'value > 90' },
  { label: 'quality == "good"', value: 'quality == "good"' },
  { label: 'driver == "x" && value > 50', value: 'driver == "x" && value > 50' },
]

/**
 * Default sample data point for the wizard's Playground (POST /rules/preview)
 * mini form. Kept beside the other wizard metadata so the defaults stay
 * feature-owned; the RulePlayground component itself stays generic and
 * feature-agnostic (layering: components must not import features).
 */
export const PLAYGROUND_DEFAULTS = {
  driver: 'plc1',
  /** Device/group are editable playground inputs, empty by default. */
  device: '',
  group: '',
  tag: 'temperature',
  /** Raw input text — the component parses it to number when numeric. */
  value: '96.5',
  type: 'float64',
  /** 0 = Good (core Quality). */
  quality: 0,
} as const

export function flowDefaults(config: CoreCConfig | null) {
  const driver = config?.drivers?.[0]
  const tag = driver?.tags?.[0]
  return {
    ...PLAYGROUND_DEFAULTS,
    driver: driver?.name ?? PLAYGROUND_DEFAULTS.driver,
    tag: tag?.name ?? PLAYGROUND_DEFAULTS.tag,
    group: tag?.group ?? '',
    type: DATA_TYPES.find((type) => type === tag?.type) ?? PLAYGROUND_DEFAULTS.type,
    value: tag?.type === 'bool' ? 'true' : '20',
  }
}
