/**
 * YAML-mode sub-components for the Config Center page.
 *
 * Pure/presentational — props in, no business state. Companion to
 * ConfigCenterParts.tsx (toolbar) and ConfigCenterForm.tsx (form-mode cards).
 */
import Editor from '@monaco-editor/react'
import {
  ChevronDown,
  ChevronRight,
  Download,
  Eye,
  FileText,
  GitCompare,
  History,
} from 'lucide-react'
import type React from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { ScrollArea } from '@/components/ui/scroll-area'
import type { ConfigSnapshot } from '@/hooks/useConfigHistory'
import type { DiffLine } from '@/lib/yamlDiff'
import { useConfigDraftStore } from '@/stores/configDraftStore'
import { useThemeStore } from '@/stores/themeStore'

/** Changes preview — line-by-line diff against savedConfig
 *  （服务器配置 seed 后即有基线，无需提交）。 */
export const DiffPreview: React.FC<{
  lastSubmittedYaml: string | null
  diffOpen: boolean
  onToggleDiff: () => void
  diffLines: DiffLine[]
  hasDiffChanges: boolean
}> = ({ lastSubmittedYaml, diffOpen, onToggleDiff, diffLines, hasDiffChanges }) => {
  const { t } = useTranslation()
  if (lastSubmittedYaml === null) return null
  return (
    <Card className="border-border bg-card">
      <CardHeader className="p-4 pb-2 flex flex-row items-center justify-between">
        <div className="flex items-center space-x-2">
          <GitCompare className="w-4 h-4 text-primary" />
          <div className="space-y-0.5">
            <CardTitle className="text-sm font-semibold">{t('config.diff')}</CardTitle>
            <CardDescription className="text-xs">{t('config.diffDesc')}</CardDescription>
          </div>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={onToggleDiff}
          aria-expanded={diffOpen}
          aria-label={t('config.diffToggle')}
          className="h-9 w-9"
        >
          {diffOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
        </Button>
      </CardHeader>
      {diffOpen && (
        <CardContent className="p-4 pt-0">
          {hasDiffChanges ? (
            <div className="rounded-lg border border-border overflow-hidden">
              <div className="flex items-center space-x-4 px-3 py-1.5 bg-muted/40 border-b border-border text-xs">
                <span className="flex items-center space-x-1.5">
                  <span className="w-2.5 h-2.5 rounded-sm bg-status-running/40" />
                  <span className="text-muted-foreground">{t('config.diffAdded')}</span>
                </span>
                <span className="flex items-center space-x-1.5">
                  <span className="w-2.5 h-2.5 rounded-sm bg-status-error/40" />
                  <span className="text-muted-foreground">{t('config.diffRemoved')}</span>
                </span>
              </div>
              <ScrollArea className="h-72">
                <div className="font-mono text-xs">
                  {diffLines.map((line, idx) => (
                    <div
                      key={`diff-${idx}`}
                      className={`px-3 py-0.5 whitespace-pre-wrap break-all ${
                        line.type === 'added'
                          ? 'bg-status-running/10 text-status-running diff-line-add'
                          : line.type === 'removed'
                            ? 'bg-status-error/10 text-status-error diff-line-remove'
                            : 'text-muted-foreground'
                      }`}
                    >
                      <span className="inline-block w-4 select-none">
                        {line.type === 'added' ? '+' : line.type === 'removed' ? '-' : ' '}
                      </span>
                      {line.text === '' ? '\u00A0' : line.text}
                    </div>
                  ))}
                </div>
              </ScrollArea>
            </div>
          ) : (
            <div className="text-xs text-muted-foreground py-4 text-center">
              {t('config.diffNoChanges')}
            </div>
          )}
        </CardContent>
      )}
    </Card>
  )
}

/** Monaco YAML editor card. Reads the theme from the theme store directly. */
export const YamlEditorCard: React.FC<{
  yamlContent: string
  onYamlChange: (value: string) => void
}> = ({ yamlContent, onYamlChange }) => {
  const { t } = useTranslation()
  const { resolvedTheme } = useThemeStore()
  return (
    <Card className="border-border bg-card overflow-hidden">
      <CardHeader className="p-3 bg-muted/30 border-b border-border flex flex-row items-center justify-between">
        <div className="flex items-center space-x-2 text-xs font-mono text-muted-foreground">
          <FileText className="w-3.5 h-3.5 text-primary" />
          <span>{t('config.corecYaml')}</span>
        </div>
        <span className="text-xs text-muted-foreground">{t('config.envVarNote')}</span>
      </CardHeader>
      <div className="h-[60vh] min-h-[320px] md:h-[480px]">
        <Editor
          height="100%"
          defaultLanguage="yaml"
          value={yamlContent}
          saveViewState={false}
          onMount={(editor) => {
            const cursor = useConfigDraftStore.getState().cursor
            if (cursor) {
              editor.setPosition(cursor)
              editor.revealPositionInCenterIfOutsideViewport(cursor)
            }
            const listener = editor.onDidChangeCursorPosition(({ position }) => {
              useConfigDraftStore.setState({
                cursor: { lineNumber: position.lineNumber, column: position.column },
              })
            })
            editor.onDidDispose(() => listener.dispose())
          }}
          onChange={(val) => onYamlChange(val ?? '')}
          theme={resolvedTheme === 'dark' ? 'vs-dark' : 'light'}
          options={{
            minimap: { enabled: false },
            fontSize: 12,
            fontFamily: "'JetBrains Mono', Consolas, monospace",
            lineNumbers: 'on',
            ariaLabel: t('config.yamlDraft'),
            scrollBeyondLastLine: false,
            tabSize: 2,
          }}
        />
      </div>
    </Card>
  )
}

/** In-memory history for the active connection only. */
export const ChangeHistoryCard: React.FC<{
  history: ConfigSnapshot[]
  onRestore: (snapshot: ConfigSnapshot) => void
  onClear: () => void
}> = ({ history, onRestore, onClear }) => {
  const { t } = useTranslation()
  const { resolvedTheme } = useThemeStore()
  const [selected, setSelected] = useState<ConfigSnapshot | null>(null)
  const previewSnap = selected && history.includes(selected) ? selected : null
  return (
    <Card className="border-border bg-card">
      <CardHeader className="p-4 pb-2">
        <CardTitle className="text-sm font-semibold flex items-center space-x-2">
          <History className="w-4 h-4 text-primary" />
          <span>{t('config.history')}</span>
        </CardTitle>
        <CardDescription className="text-xs">{t('config.historyDesc')}</CardDescription>
        {history.length > 0 && (
          <Button size="sm" variant="outline" className="w-fit" onClick={onClear}>
            {t('config.clearHistory')}
          </Button>
        )}
      </CardHeader>
      <CardContent className="p-4 pt-0">
        {history.length === 0 ? (
          <div className="text-xs text-muted-foreground py-4 text-center">
            {t('config.historyEmpty')}
          </div>
        ) : (
          <ScrollArea className="h-64">
            <div className="space-y-2 pr-3">
              {history.map((snap, idx) => (
                <div
                  key={`snap-${snap.timestamp}-${idx}`}
                  className="flex items-center justify-between gap-2 p-2.5 rounded-lg bg-muted/40 border border-border"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-mono text-foreground">
                      {new Date(snap.timestamp).toLocaleString()}
                    </div>
                    <div className="text-xs text-muted-foreground truncate" title={snap.etag}>
                      {snap.action} · {snap.etag ?? t('config.noVersion')}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setSelected(snap)}
                      className="h-7 px-2 text-xs"
                      aria-label={t('config.previewSnapshot')}
                    >
                      <Eye className="w-3.5 h-3.5" />
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => onRestore(snap)}
                      className="h-7 text-xs"
                      aria-label={t('config.historyLoadIntoEditor')}
                    >
                      <Download className="w-3 h-3 mr-1" />
                      {t('config.historyLoadIntoEditor')}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </ScrollArea>
        )}
      </CardContent>

      {/* Snapshot preview dialog */}
      <Dialog open={previewSnap !== null} onOpenChange={(open) => !open && setSelected(null)}>
        <DialogContent className="max-w-3xl max-h-[80vh]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-sm">
              <Eye className="w-4 h-4 text-primary" />
              {t('config.previewSnapshot')}
            </DialogTitle>
            <DialogDescription className="text-xs">
              {previewSnap
                ? `${new Date(previewSnap.timestamp).toLocaleString()} — ${previewSnap.action}`
                : ''}
            </DialogDescription>
          </DialogHeader>
          <div className="h-[55vh] min-h-[300px] rounded-lg border border-border overflow-hidden">
            <Editor
              height="100%"
              defaultLanguage="yaml"
              value={previewSnap?.yaml ?? ''}
              saveViewState={false}
              theme={resolvedTheme === 'dark' ? 'vs-dark' : 'light'}
              options={{
                minimap: { enabled: false },
                fontSize: 12,
                fontFamily: "'JetBrains Mono', Consolas, monospace",
                lineNumbers: 'on',
                readOnly: true,
                scrollBeyondLastLine: false,
                tabSize: 2,
              }}
            />
          </div>
        </DialogContent>
      </Dialog>
    </Card>
  )
}
