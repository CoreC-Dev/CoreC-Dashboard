/**
 * NodeConfigEditor
 *
 * Structured form editor for the `node` section of CoreCConfig.
 * Covers: id, role, subscribe[], topic-prefix.
 *
 * The node config has conditional logic:
 *
 *   - When `id` is empty → auto-discovery is disabled.
 *     The role/subscribe/topic-prefix fields are hidden with an info banner.
 *   - When `id` is set → auto-discovery enabled. Role becomes relevant:
 *       collector  → has drivers, publishes data, no upstream (subscribe hidden)
 *       relay      → receives from upstream, republishes (subscribe shown)
 *       aggregator → receives from multiple upstreams (subscribe shown)
 *       sink       → receives from upstream, does not republish (subscribe shown)
 *   - `subscribe` is only shown for relay/aggregator/sink roles.
 *   - `topic-prefix` defaults to "topo" and controls auto topic format:
 *       {prefix}/{node-id}/data/{driver}/{tag}
 *
 * Integration: edits go through configStore.updateNodeField(), which updates
 * the working config and sets dirty=true.
 *
 * Hot-reload: node config requires engine restart (not hot-updatable).
 */
import { Info, Network, Workflow } from 'lucide-react'
import type React from 'react'
import { useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { RestartBadge } from '@/components/admin/DetailPageParts'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { cn } from '@/lib/cn'
import { useConfigStore } from '@/stores/configStore'
import type { NodeConfig } from '@/types/config'

interface RoleMeta {
  role: string
  labelKey: string
  descKey: string
  showSubscribe: boolean
}

const ROLE_META: RoleMeta[] = [
  {
    role: 'collector',
    labelKey: 'nodeConfig.roleCollector',
    descKey: 'nodeConfig.roleCollectorDesc',
    showSubscribe: false,
  },
  {
    role: 'relay',
    labelKey: 'nodeConfig.roleRelay',
    descKey: 'nodeConfig.roleRelayDesc',
    showSubscribe: true,
  },
  {
    role: 'aggregator',
    labelKey: 'nodeConfig.roleAggregator',
    descKey: 'nodeConfig.roleAggregatorDesc',
    showSubscribe: true,
  },
  {
    role: 'sink',
    labelKey: 'nodeConfig.roleSink',
    descKey: 'nodeConfig.roleSinkDesc',
    showSubscribe: true,
  },
]

// Subscribe list editor (multi-value string array).
interface SubscribeEditorProps {
  value: string[]
  onChange: (val: string[]) => void
}

const SubscribeEditor: React.FC<SubscribeEditorProps> = ({ value, onChange }) => {
  const { t } = useTranslation()
  const id = useId()
  const composing = useRef(false)
  const [input, setInput] = useState('')

  const add = () => {
    const trimmed = input.trim()
    if (trimmed && !value.includes(trimmed)) {
      onChange([...value, trimmed])
      setInput('')
    }
  }

  const remove = (idx: number) => {
    onChange(value.filter((_, i) => i !== idx))
  }

  return (
    <div className="space-y-2">
      <Label id={`${id}-label`} htmlFor={id} className="text-xs font-medium">
        {t('nodeConfig.subscribe')}
      </Label>
      <div className="flex gap-2">
        <Input
          id={id}
          aria-describedby={value.length ? `${id}-help` : `${id}-help ${id}-empty`}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onCompositionStart={() => {
            composing.current = true
          }}
          onCompositionEnd={() => {
            composing.current = false
          }}
          onKeyDown={(e) => {
            if (
              e.key === 'Enter' &&
              !composing.current &&
              !e.nativeEvent.isComposing &&
              e.nativeEvent.keyCode !== 229
            ) {
              e.preventDefault()
              add()
            }
          }}
          placeholder={t('nodeConfig.subscribePlaceholder')}
          className="h-8 text-xs font-mono flex-1"
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={add}
          aria-describedby={`${id}-label`}
          disabled={!input.trim()}
          className="h-8 text-xs shrink-0"
        >
          {t('common.add')}
        </Button>
      </div>
      {value.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {value.map((node, idx) => (
            <span
              key={`${node}-${idx}`}
              className="inline-flex items-center gap-1 rounded-md border border-border bg-muted/40 px-2 py-1 text-xs font-mono"
            >
              {node}
              <button
                type="button"
                aria-label={`${t('common.delete')} ${node}`}
                aria-describedby={`${id}-label`}
                onClick={() => remove(idx)}
                className="size-6 text-muted-foreground hover:text-destructive"
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      {value.length === 0 && (
        <p id={`${id}-empty`} className="text-xs text-muted-foreground">
          {t('nodeConfig.subscribeEmpty')}
        </p>
      )}
      <p id={`${id}-help`} className="text-xs text-muted-foreground leading-snug">
        {t('nodeConfig.subscribeHelp')}
      </p>
    </div>
  )
}

export const NodeConfigEditor: React.FC = () => {
  const { t } = useTranslation()
  const workingConfig = useConfigStore((s) => s.workingConfig)
  const updateNodeField = useConfigStore((s) => s.updateNodeField)
  const resetToEmpty = useConfigStore((s) => s.resetToEmpty)
  const dirty = useConfigStore((s) => s.dirty)

  const id = useId()
  const [expanded, setExpanded] = useState(true)

  if (!workingConfig) {
    return (
      <Card className="border-border bg-card">
        <CardHeader className="p-4 pb-2">
          <CardTitle className="text-sm font-semibold flex items-center gap-2">
            <Network className="w-4 h-4 text-primary" />
            <span>{t('nodeConfig.title')}</span>
          </CardTitle>
        </CardHeader>
        <CardContent className="p-4 pt-0">
          <Button
            variant="outline"
            size="sm"
            onClick={() => resetToEmpty()}
            className="h-8 text-xs"
          >
            {t('globalConfig.initConfig')}
          </Button>
        </CardContent>
      </Card>
    )
  }

  const node: NodeConfig = workingConfig.node ?? {}
  const hasNodeId = !!node.id?.trim()
  const currentRole = node.role ?? 'collector'
  const roleMeta = ROLE_META.find((m) => m.role === currentRole) ?? ROLE_META[0]!
  const showSubscribe = hasNodeId && roleMeta.showSubscribe

  return (
    <Card className="border-border bg-card">
      <CardHeader className="p-4 pb-2">
        <div className="flex items-center justify-between">
          <CardTitle className="text-sm font-semibold flex items-center gap-2">
            <Workflow className="w-4 h-4 text-primary" />
            <span id={`${id}-title`}>{t('nodeConfig.title')}</span>
            <RestartBadge label={t('nodeConfig.restartRequired')} />
            {dirty && (
              <Badge
                variant="outline"
                className="text-xs border-status-warning/40 text-status-warning"
              >
                {t('globalConfig.unsaved')}
              </Badge>
            )}
          </CardTitle>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 text-xs"
            type="button"
            aria-expanded={expanded}
            aria-controls={`${id}-fields`}
            aria-describedby={`${id}-title`}
            onClick={() => setExpanded((e) => !e)}
          >
            {expanded ? t('common.collapse') : t('common.expand')}
          </Button>
        </div>
        <CardDescription className="text-xs">{t('nodeConfig.desc')}</CardDescription>
      </CardHeader>

      <div id={`${id}-fields`} hidden={!expanded}>
        <CardContent className="p-4 pt-0 space-y-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Label htmlFor={`${id}-node`} className="text-xs font-medium">
                {t('nodeConfig.nodeId')}
              </Label>
            </div>
            <Input
              id={`${id}-node`}
              aria-describedby={hasNodeId ? `${id}-node-help` : `${id}-node-help ${id}-disabled`}
              value={node.id ?? ''}
              onChange={(e) => updateNodeField('id', e.target.value || undefined)}
              placeholder="e.g. factory-collector-01"
              className="h-8 text-xs font-mono"
            />
            <p id={`${id}-node-help`} className="text-xs text-muted-foreground leading-snug">
              {t('nodeConfig.nodeIdHelp')}
            </p>
          </div>

          {!hasNodeId && (
            <div className="flex items-start gap-2 rounded-lg border border-status-queued/30 bg-status-queued/10 p-3 text-xs text-status-queued dark:text-status-queued">
              <Info className="w-4 h-4 shrink-0 mt-0.5" />
              <div id={`${id}-disabled`}>
                <div className="font-medium">{t('nodeConfig.autoDiscoveryDisabled')}</div>
                <p className="text-xs mt-0.5">{t('nodeConfig.autoDiscoveryDisabledDesc')}</p>
              </div>
            </div>
          )}

          {hasNodeId && (
            <div className="space-y-3 p-3 rounded-lg bg-muted/30 border border-border">
              <fieldset className="min-w-0 space-y-2">
                <legend className="text-xs font-medium">{t('nodeConfig.role')}</legend>
                <div className="grid grid-cols-2 gap-2">
                  {ROLE_META.map((meta) => (
                    <label
                      key={meta.role}
                      htmlFor={`${id}-role-${meta.role}`}
                      className={cn(
                        'flex flex-col gap-1 rounded-lg border p-2.5 cursor-pointer transition-colors',
                        currentRole === meta.role
                          ? 'border-primary bg-primary/5 ring-1 ring-primary/30'
                          : 'border-border hover:border-primary/40 hover:bg-accent/30',
                      )}
                    >
                      <span className="flex items-center gap-2">
                        <input
                          type="radio"
                          id={`${id}-role-${meta.role}`}
                          name={`${id}-role`}
                          aria-labelledby={`${id}-${meta.role}-label`}
                          aria-describedby={`${id}-${meta.role}-desc`}
                          value={meta.role}
                          checked={currentRole === meta.role}
                          onChange={() => updateNodeField('role', meta.role)}
                          className="h-3.5 w-3.5"
                        />
                        <span id={`${id}-${meta.role}-label`} className="text-xs font-medium">
                          {t(meta.labelKey)}
                        </span>
                      </span>
                      <span
                        id={`${id}-${meta.role}-desc`}
                        className="text-xs text-muted-foreground leading-snug ml-5"
                      >
                        {t(meta.descKey)}
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>

              {showSubscribe && (
                <div className="pt-2 border-t border-border/40">
                  <SubscribeEditor
                    value={node.subscribe ?? []}
                    onChange={(val) =>
                      updateNodeField('subscribe', val.length > 0 ? val : undefined)
                    }
                  />
                </div>
              )}

              <div className="space-y-1 pt-2 border-t border-border/40">
                <Label htmlFor={`${id}-prefix`} className="text-xs font-medium">
                  {t('nodeConfig.topicPrefix')}
                </Label>
                <Input
                  id={`${id}-prefix`}
                  aria-describedby={`${id}-prefix-help ${id}-preview`}
                  value={node['topic-prefix'] ?? ''}
                  onChange={(e) => updateNodeField('topic-prefix', e.target.value || undefined)}
                  placeholder="topo"
                  className="h-8 text-xs font-mono"
                />
                <p id={`${id}-prefix-help`} className="text-xs text-muted-foreground leading-snug">
                  {t('nodeConfig.topicPrefixHelp')}
                </p>
              </div>
            </div>
          )}

          {hasNodeId && (
            <div id={`${id}-preview`} className="rounded-md border border-border bg-muted/20 p-3">
              <div className="text-xs text-muted-foreground uppercase font-semibold mb-1">
                {t('nodeConfig.topicPreview')}
              </div>
              <code className="text-xs font-mono text-primary break-all">
                {node['topic-prefix'] || 'topo'}/{node.id}/data/&#123;driver&#125;/&#123;tag&#125;
              </code>
            </div>
          )}
        </CardContent>
      </div>
    </Card>
  )
}
