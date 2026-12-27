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
import { createRequestId } from '@/lib/randomId'
import { WriteFailure } from '@/lib/writeValidation'
import type { WriteCommand } from '@/types/models'
import { parseRulePreviewJson } from '@/types/rulePreview'

const MAX_STEPS = 8
const MAX_TOOL_CALLS = 8
const MAX_TURN_BYTES = 1024 * 1024
const MAX_TURN_MS = 90_000

export interface ConfirmRequest {
  tool: AssistantToolSpec
  args: Record<string, unknown>
  target: string
  review?: Record<string, unknown>
  command?: WriteCommand
}

export interface TurnCallbacks extends Pick<ProviderSendOptions, 'beforeSend' | 'onDispatch'> {
  onDelta: (text: string) => void
  canWrite?: () => boolean
  confirm: (req: ConfirmRequest) => Promise<boolean>
}

export interface TurnResult {
  text: string
  truncated: boolean
  messages: AssistantMessage[]
  unverified: boolean
  controlReceipt?: boolean
}

function outbound(tools: AssistantToolSpec[]): OutboundTool[] {
  return tools.map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.schema },
  }))
}

function parseArgs(raw: string): Record<string, unknown> | null {
  try {
    const v = parseRulePreviewJson(raw)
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
      if (!cb.canWrite?.() || !(spec.prepare || spec.inspect))
        throw new WriteFailure('unsent', 'cannotVerify')
      if (spec.prepare) command = await spec.prepare(args, target)
      const review = await spec.inspect?.(args, target)
      checkTarget(target)
      if (!cb.canWrite()) throw new WriteFailure('unsent', 'cannotVerify')
      const approved = await cb.confirm({ tool: spec, args, target: target.label, command, review })
      if (!approved)
        throw new WriteFailure('unsent', 'invalidCommand', 'the operator declined this write')
      checkTarget(target)
      if (!cb.canWrite()) throw new WriteFailure('unsent', 'cannotVerify')
      if (
        spec.inspect &&
        JSON.stringify(review) !== JSON.stringify(await spec.inspect(args, target))
      )
        throw new WriteFailure('unsent', 'routeChanged')
      if (!cb.canWrite()) throw new WriteFailure('unsent', 'cannotVerify')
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

/** One question has a shared deadline and a single control proposal, regardless of SSE rounds. */
export async function runTurn(
  provider: AssistantProvider,
  history: AssistantMessage[],
  tools: AssistantToolSpec[],
  cb: TurnCallbacks,
  signal: AbortSignal,
): Promise<TurnResult> {
  const controller = new AbortController()
  const stop = () => controller.abort()
  signal.throwIfAborted()
  signal.addEventListener('abort', stop, { once: true })
  let timer: ReturnType<typeof setTimeout> | undefined
  const appended: AssistantMessage[] = []
  const partial = (): TurnResult => ({
    text: '',
    truncated: true,
    messages: appended,
    unverified: true,
  })
  const deadline = new Promise<TurnResult>((resolve) => {
    timer = setTimeout(() => {
      resolve(partial())
      stop()
    }, MAX_TURN_MS)
  })
  try {
    return await Promise.race([
      deadline,
      runRounds(provider, history, tools, cb, controller.signal, appended, partial),
    ])
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', stop)
  }
}
async function runRounds(
  provider: AssistantProvider,
  history: AssistantMessage[],
  tools: AssistantToolSpec[],
  cb: TurnCallbacks,
  signal: AbortSignal,
  appended: AssistantMessage[],
  partial: () => TurnResult,
): Promise<TurnResult> {
  const target = captureWriteTarget(signal)
  const working: AssistantMessage[] = [
    {
      role: 'system',
      content: `Use current, exact tool results for operational claims. State when information is missing, stale, partial or unverified. A write acknowledgement is not a readback. Never infer success from unknown, unsent, or rejected results. Do not repeat a refused or uncertain action. For data delivery questions, look for delivery in list_transports or a diagnostics_snapshot scoped to the primary transport (include transport_status).\n${DELIVERY_GUIDANCE}`,
    },
    ...history,
  ]
  const defs = outbound(tools)
  const taskId = createRequestId()
  let remaining = MAX_TURN_BYTES
  let calls = 0
  const repeats = new Map<string, number>()
  for (let step = 0; step < MAX_STEPS; step++) {
    if (signal.aborted) break
    checkTarget(target)
    let turn: ChatTurn
    const bytes = estimateChatRequestBytes(provider, working, defs)
    remaining -= bytes
    if (remaining < 0 || bytes > 512 * 1024) break
    try {
      turn = await streamChat(provider, working, defs, cb.onDelta, signal, {
        taskId,
        kind: 'assistant-chat',
        beforeSend: async (info) => {
          checkTarget(target)
          const grant = await cb.beforeSend?.(info, signal)
          checkTarget(target)
          return grant
        },
        categories: chatDataCategories(working, defs.length > 0),
        onDispatch: () => {
          checkTarget(target)
          cb.onDispatch?.()
        },
      })
    } catch (err) {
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
        unverified: true,
      }
    }
    for (const call of turn.toolCalls) {
      if (signal.aborted) break
      checkTarget(target)
      const spec = tools.find((t) => t.name === call.name)
      const args = parseArgs(call.arguments)
      const fingerprint = JSON.stringify([
        call.name,
        args ? Object.entries(args).sort(([a], [b]) => a.localeCompare(b)) : null,
      ])
      const count = (repeats.get(fingerprint) ?? 0) + 1
      if (++calls > MAX_TOOL_CALLS || count > 2) return partial()
      repeats.set(fingerprint, count)
      const result = await perform(call, spec, target, cb, signal)
      const toolMsg: AssistantMessage = {
        role: 'tool',
        toolCallId: call.id,
        toolName: call.name,
        content: result.content,
        ...(result.toolError ? { toolError: result.toolError } : {}),
      }
      appended.push(toolMsg)
      working.push(toolMsg)
      // The independent receipt is the only answer about a control. No implicit
      // retry, second proposal or automatic disclosure of its outcome to the model.
      if (spec?.toolClass === 'write')
        return {
          text: '',
          truncated: false,
          unverified: true,
          controlReceipt: true,
          messages: appended,
        }
    }
  }
  return partial()
}
