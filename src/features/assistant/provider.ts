/**
 * features/assistant/provider.ts - the OpenAI-compatible chat client.
 *
 * Works with any OpenAI-compatible endpoint (vLLM, LiteLLM, one-api, a cloud
 * vendor's compatible gateway) via one chat/completions endpoint plus SSE
 * deltas.
 *
 * No automatic retries; errors are shown to the operator, who decides to send
 * again.
 */
import { getActiveConnection, getConnectionGeneration } from '@/api/activeConnection'
import type { ProviderSendInfo, SendGrant } from '@/lib/aiEgress'
import { assertNoSecrets, classifyEndpoint, isHostAllowed } from '@/lib/aiEgress'
import type { AssistantMessage, AssistantProvider, ToolCall } from '@/types/assistant'

/** One outbound tool description, in OpenAI function-calling shape. */
export interface OutboundTool {
  type: 'function'
  function: {
    name: string
    description: string
    parameters: Record<string, unknown>
  }
}

/** What a provider turn produced: prose and/or tool calls. */
export interface ChatTurn {
  content: string
  toolCalls: ToolCall[]
}

export class ProviderError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'ProviderError'
    this.status = status
  }
}

/** The messages array in OpenAI wire shape. */
interface WireMessage {
  role: string
  content: string | null
  tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[]
  tool_call_id?: string
  name?: string
}

function toWire(messages: AssistantMessage[]): WireMessage[] {
  return messages.map((m) => {
    if (m.role === 'tool') {
      return { role: 'tool', content: m.content, tool_call_id: m.toolCallId ?? '' }
    }
    if (m.toolCalls && m.toolCalls.length > 0) {
      return {
        role: m.role,
        content: m.content || null,
        tool_calls: m.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: { name: tc.name, arguments: tc.arguments },
        })),
      }
    }
    return { role: m.role, content: m.content }
  })
}

function endpoint(baseUrl: string): string {
  const parsed = new URL(baseUrl)
  if (parsed.username || parsed.password) {
    throw new Error('Provider URLs must not contain embedded credentials.')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Provider URLs must use HTTP or HTTPS.')
  }
  return `${baseUrl.trim().replace(/\/+$/, '')}/chat/completions`
}

function requestBody(
  provider: AssistantProvider,
  messages: AssistantMessage[],
  tools: OutboundTool[],
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: provider.model,
    messages: toWire(messages),
    stream: true,
  }
  if (tools.length > 0) {
    body.tools = tools
    body.tool_choice = 'auto'
  }
  return body
}

export interface ProviderSendOptions {
  beforeSend?: (info: ProviderSendInfo, signal: AbortSignal) => Promise<SendGrant>
  categories?: string[]
  onDispatch?: () => void
}

/** Exact UTF-8 size of the JSON request body sent by streamChat (HTTP headers excluded). */
export function estimateChatRequestBytes(
  provider: AssistantProvider,
  messages: AssistantMessage[],
  tools: OutboundTool[],
): number {
  return new TextEncoder().encode(JSON.stringify(requestBody(provider, messages, tools))).byteLength
}

function headers(p: AssistantProvider): Headers {
  const h = new Headers({ 'Content-Type': 'application/json', Accept: 'text/event-stream' })
  // Only send the Authorization header when a key exists.
  if (p.apiKey) h.set('Authorization', `Bearer ${p.apiKey}`)
  for (const [k, v] of Object.entries(p.headers ?? {})) h.set(k, v)
  return h
}

/** Reads a provider error body into a human sentence, verbatim where useful. */
async function errorText(res: Response): Promise<string> {
  const body = await res.text().catch(() => '')
  if (!body) return `HTTP ${res.status}`
  try {
    const j = JSON.parse(body) as { error?: { message?: string } | string; message?: string }
    if (typeof j.error === 'string') return `${res.status} ${j.error}`
    if (j.error && typeof j.error === 'object' && j.error.message)
      return `${res.status} ${j.error.message}`
    if (j.message) return `${res.status} ${j.message}`
  } catch {
    // not JSON - fall through to the raw text, clipped by the caller
  }
  return `${res.status} ${body.slice(0, 300)}`
}

/**
 * streamChat runs one provider turn, invoking onDelta for each content
 * fragment and resolving with the accumulated prose + tool calls.
 */
export async function streamChat(
  provider: AssistantProvider,
  messages: AssistantMessage[],
  tools: OutboundTool[],
  onDelta: (text: string) => void,
  signal: AbortSignal,
  options: ProviderSendOptions = {},
): Promise<ChatTurn> {
  provider = { ...provider, ...(provider.headers ? { headers: { ...provider.headers } } : {}) }
  const body = requestBody(provider, messages, tools)
  const serializedBody = JSON.stringify(body)
  const requestBytes = new TextEncoder().encode(serializedBody).byteLength
  const { host, external } = classifyEndpoint(provider.baseUrl)
  const generation = getConnectionGeneration()
  const connectionSecret = getActiveConnection()?.secret
  assertNoSecrets(body, [
    provider.apiKey ?? '',
    ...Object.values(provider.headers ?? {}),
    connectionSecret ?? '',
  ])
  signal.throwIfAborted()

  if (external && !isHostAllowed(host) && !options.beforeSend) {
    throw new Error('This external model host is not approved. Add it in Settings before sending.')
  }
  const usedTools = [...new Set(messages.flatMap((m) => (m.toolName ? [m.toolName] : [])))]
  const grant = await options.beforeSend?.(
    {
      host,
      external,
      requestBytes,
      origin: new URL(provider.baseUrl).origin,
      categories: options.categories,
      tools: usedTools,
    },
    signal,
  )
  signal.throwIfAborted()
  if (generation !== getConnectionGeneration())
    throw new DOMException('Connection changed', 'AbortError')
  if (external && grant !== 'once' && !isHostAllowed(host)) {
    throw new Error('This external model host is not approved. Add it in Settings before sending.')
  }

  const controller = new AbortController()
  const timeoutMs =
    typeof provider.timeoutMs === 'number' &&
    Number.isFinite(provider.timeoutMs) &&
    provider.timeoutMs > 0
      ? Math.min(provider.timeoutMs, 2_147_483_647)
      : 60_000
  const abort = () =>
    controller.abort(signal.reason ?? new DOMException('Request cancelled', 'AbortError'))
  signal.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(
    () => controller.abort(new DOMException('The model request timed out.', 'TimeoutError')),
    timeoutMs,
  )
  let rejectAbort: ((reason: unknown) => void) | undefined
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAbort = reject
  })
  const onAbort = () => rejectAbort?.(controller.signal.reason)
  controller.signal.addEventListener('abort', onAbort, { once: true })
  try {
    options.onDispatch?.()
    return await Promise.race([
      readCompletion(provider, serializedBody, onDelta, controller.signal),
      aborted,
    ])
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
    controller.signal.removeEventListener('abort', onAbort)
  }
}

async function readCompletion(
  provider: AssistantProvider,
  serializedBody: string,
  onDelta: (text: string) => void,
  signal: AbortSignal,
): Promise<ChatTurn> {
  signal.throwIfAborted()
  const res = await fetch(endpoint(provider.baseUrl), {
    method: 'POST',
    redirect: 'error',
    headers: headers(provider),
    body: serializedBody,
    signal,
  })
  if (!res.ok || !res.body) {
    throw new ProviderError(res.status, await errorText(res))
  }

  const reader = res.body.getReader()
  const cancelReader = () => {
    void reader.cancel().catch(() => undefined)
  }
  signal.addEventListener('abort', cancelReader, { once: true })
  const decoder = new TextDecoder()
  let buffer = ''
  let content = ''
  // Tool-call fragments stream in by index; each carries part of the JSON args.
  const partial = new Map<number, { id: string; name: string; arguments: string }>()

  const consume = (line: string): boolean => {
    const trimmed = line.trim()
    if (!trimmed?.startsWith('data:')) return false
    const data = trimmed.slice(5).trim()
    if (data === '[DONE]') return true
    let chunk: {
      choices?: {
        delta?: {
          content?: string
          tool_calls?: {
            index: number
            id?: string
            function?: { name?: string; arguments?: string }
          }[]
        }
      }[]
    }
    try {
      chunk = JSON.parse(data)
    } catch {
      return false // a keep-alive or a comment line; ignore
    }
    const delta = chunk.choices?.[0]?.delta
    if (!delta) return false
    if (delta.content) {
      content += delta.content
      onDelta(delta.content)
    }
    for (const tc of delta.tool_calls ?? []) {
      const cur = partial.get(tc.index) ?? { id: '', name: '', arguments: '' }
      if (tc.id) cur.id = tc.id
      if (tc.function?.name) cur.name = tc.function.name
      if (tc.function?.arguments) cur.arguments += tc.function.arguments
      partial.set(tc.index, cur)
    }
    return false
  }

  try {
    for (;;) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      // SSE events are newline-delimited; keep the trailing partial line.
      let nl: number
      while ((nl = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nl)
        buffer = buffer.slice(nl + 1)
        if (consume(line)) {
          reader.cancel().catch(() => undefined)
          return { content, toolCalls: toToolCalls(partial) }
        }
      }
    }
    if (buffer) consume(buffer)
    return { content, toolCalls: toToolCalls(partial) }
  } finally {
    signal.removeEventListener('abort', cancelReader)
    reader.releaseLock()
  }
}

function toToolCalls(
  partial: Map<number, { id: string; name: string; arguments: string }>,
): ToolCall[] {
  return [...partial.entries()]
    .sort(([a], [b]) => a - b)
    .map(([idx, p], n) => ({
      id: p.id || `call_${idx}_${n}`,
      name: p.name,
      arguments: p.arguments,
    }))
    .filter((tc) => tc.name !== '')
}
