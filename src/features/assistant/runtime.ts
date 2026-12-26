import { captureWriteTarget, isWriteTargetCurrent, type WriteTarget } from '@/api/writeTarget'
import { DELIVERY_GUIDANCE } from '@/features/assistant/delivery'
import {
  type ChatTurn,
  estimateChatRequestBytes,
  type OutboundTool,
  type ProviderSendOptions,
  streamChat,
} from '@/features/assistant/provider'
import { trackTool } from '@/features/assistant/toolReceipts'
import { failedTool } from '@/features/assistant/toolWrite'
import type {
  AssistantMessage,
  AssistantProvider,
  AssistantToolSpec,
  ToolCall,
  ToolResult,
} from '@/features/assistant/types'
import { classifyEndpoint, recordEgress } from '@/lib/aiEgress'
import { WriteFailure } from '@/lib/writeValidation'
import type { WriteCommand } from '@/types/models'

const MAX_STEPS = 8

export interface ConfirmRequest {
  tool: AssistantToolSpec
  args: Record<string, unknown>
  target: string
  command?: WriteCommand
}

export interface TurnCallbacks extends Pick<ProviderSendOptions, 'beforeSend' | 'onDispatch'> {
  onDelta: (text: string) => void
  confirm: (req: ConfirmRequest) => Promise<boolean>
}

export interface TurnResult {
  text: string
  truncated: boolean
  messages: AssistantMessage[]
  unverified: boolean
}

function outbound(tools: AssistantToolSpec[]): OutboundTool[] {
  return tools.map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.schema },
  }))
}

function parseArgs(raw: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(raw || '{}')
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function checkTarget(target: WriteTarget) {
  if (!isWriteTargetCurrent(target)) throw new DOMException('Target changed', 'AbortError')
}

async function perform(
  call: ToolCall,
  spec: AssistantToolSpec | undefined,
  target: WriteTarget,
  cb: TurnCallbacks,
  signal: AbortSignal,
) {
  const args = parseArgs(call.arguments)
  const write = spec?.toolClass === 'write'
  const receipt = trackTool(target, call.name, write, signal, args ?? {})
  let command: WriteCommand | undefined
  let result: ToolResult
  let started = false
  try {
    if (!spec) throw new Error(`unknown tool ${call.name}`)
    if (!args) throw new Error('Invalid tool arguments')
    if (write) {
      if (spec.prepare) command = await spec.prepare(args, target)
      checkTarget(target)
      const approved = await cb.confirm({ tool: spec, args, target: target.label, command })
      if (!approved)
        throw new WriteFailure('unsent', 'invalidCommand', 'the operator declined this write')
    }
    checkTarget(target)
    receipt.start(command)
    checkTarget(target)
    started = true
    result = await spec.execute(args, command)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    result = failedTool(started ? error : new WriteFailure('unsent'), reason, write)
  }
  // Complete this even after a stop or navigation; it belongs to the original target.
  receipt.finish(result, command)
  return result
}

const toolData: Record<string, string> = {
  list_drivers: 'driver_status',
  driver_status: 'driver_status',
  list_paused_drivers: 'driver_status',
  list_transports: 'transport_status',
  transport_status: 'transport_status',
  get_stats: 'engine_stats',
  read_tag: 'tag_value',
  list_tags: 'tag_value',
  list_alerts: 'alerts',
  failed_writes: 'dead_letters',
  get_configs: 'redacted_config_projection',
  diagnostics_snapshot: 'diagnostic_evidence',
  list_rules: 'rule_expression',
  preview_rules_batch: 'rule_expression',
  get_tags_catalog: 'tag_catalog',
  validate_configs: 'config_validation',
  write_tag: 'control_actions',
  ack_alert: 'control_actions',
  pause_driver: 'control_actions',
  resume_driver: 'control_actions',
}

/** Only report the kinds returned so far, not all the tools that could run. */
export function chatDataCategories(messages: AssistantMessage[], hasTools: boolean) {
  const categories = new Set(['conversation'])
  if (hasTools) categories.add('tool_schemas')
  for (const message of messages) {
    if (message.role !== 'tool') continue
    categories.add('tool_results')
    if (message.toolError || !message.toolName) continue
    const kind = toolData[message.toolName]
    if (typeof kind === 'string') categories.add(kind)
  }
  return [...categories]
}

/** No previous turn, static projection, validation, or write proves a fresh read. */
const liveReads = new Set([
  'list_drivers',
  'driver_status',
  'list_tags',
  'read_tag',
  'list_transports',
  'transport_status',
  'get_stats',
  'list_rules',
  'failed_writes',
  'diagnostics_snapshot',
  'list_alerts',
  'list_paused_drivers',
])

export async function runTurn(
  provider: AssistantProvider,
  history: AssistantMessage[],
  tools: AssistantToolSpec[],
  cb: TurnCallbacks,
  signal: AbortSignal,
): Promise<TurnResult> {
  const target = captureWriteTarget(signal)
  const appended: AssistantMessage[] = []
  const working: AssistantMessage[] = [
    {
      role: 'system',
      content: `Use current, exact tool results for operational claims. State when information is missing, stale, partial or unverified. A write acknowledgement is not a readback. Never infer success from unknown, unsent, or rejected results. Do not repeat a refused or uncertain action. For data delivery questions, look for delivery in list_transports or a diagnostics_snapshot scoped to the primary transport (include transport_status).\n${DELIVERY_GUIDANCE}`,
    },
    ...history,
  ]
  const defs = outbound(tools)
  const { host } = classifyEndpoint(provider.baseUrl)
  let evidence = false
  let incomplete = false
  for (let step = 0; step < MAX_STEPS; step++) {
    if (signal.aborted) break
    checkTarget(target)
    let turn: ChatTurn
    const bytes = estimateChatRequestBytes(provider, working, defs)
    let dispatched = false
    try {
      turn = await streamChat(provider, working, defs, cb.onDelta, signal, {
        beforeSend: async (info) => {
          checkTarget(target)
          const grant = await cb.beforeSend?.(info, signal)
          checkTarget(target)
          return grant
        },
        categories: chatDataCategories(working, defs.length > 0),
        onDispatch: () => {
          checkTarget(target)
          dispatched = true
          cb.onDispatch?.()
        },
      })
      recordEgress({
        at: new Date().toISOString(),
        host,
        kind: 'assistant-chat',
        bytes,
        evidenceIds: [],
        status: 'sent',
      })
    } catch (err) {
      if (dispatched)
        recordEgress({
          at: new Date().toISOString(),
          host,
          kind: 'assistant-chat',
          bytes,
          evidenceIds: [],
          status: 'failed',
        })
      if (signal.aborted) break
      throw err
    }
    if (signal.aborted) break
    checkTarget(target)
    const message: AssistantMessage = {
      role: 'assistant',
      content: turn.content,
      ...(turn.toolCalls.length ? { toolCalls: turn.toolCalls } : {}),
    }
    appended.push(message)
    working.push(message)
    if (!turn.toolCalls.length) {
      return {
        text: turn.content,
        truncated: false,
        messages: appended,
        unverified: !evidence || incomplete,
      }
    }
    for (const call of turn.toolCalls) {
      if (signal.aborted) break
      checkTarget(target)
      const spec = tools.find((t) => t.name === call.name)
      const result = await perform(call, spec, target, cb, signal)
      if (result.failed || result.evidence === false) incomplete = true
      else if (spec?.toolClass === 'read' && liveReads.has(call.name)) evidence = true
      const toolMsg: AssistantMessage = {
        role: 'tool',
        toolCallId: call.id,
        toolName: call.name,
        content: result.content,
        ...(result.toolError ? { toolError: result.toolError } : {}),
      }
      appended.push(toolMsg)
      working.push(toolMsg)
    }
  }
  return { text: '', truncated: true, messages: appended, unverified: true }
}
