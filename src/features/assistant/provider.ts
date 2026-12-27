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
import { readStream } from '@/features/assistant/completionStream'
import type { ProviderSendInfo, SendGrant } from '@/lib/aiEgress'
import {
  assertNoSecrets,
  ConsentDeclined,
  classifyEndpoint,
  consumeSendGrant,
  type EgressEntry,
  recordEgress,
} from '@/lib/aiEgress'
import { createRequestId } from '@/lib/randomId'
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
  if (
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    baseUrl.includes('?') ||
    baseUrl.includes('#')
  ) {
    throw new Error('Provider URLs must not contain embedded credentials.')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Provider URLs must use HTTP or HTTPS.')
  }
  return `${parsed.href.replace(/\/+$/, '')}/chat/completions`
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
  taskId?: string
  kind?: string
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
  const destination = endpoint(provider.baseUrl)
  const { host, external } = classifyEndpoint(destination)
  const generation = getConnectionGeneration()
  const connection = getActiveConnection()
  const requestId = createRequestId()
  const metadata = {
    requestId,
    siteId: connection?.instanceId,
    taskId: options.taskId,
    host,
    providerId: provider.id,
    model: provider.model,
    kind: options.kind ?? 'assistant-chat',
    categories: options.categories,
    bytes: requestBytes,
  }
  const log = (status: EgressEntry['status']) =>
    recordEgress({ ...metadata, at: new Date().toISOString(), status })
  const usedTools = [...new Set(messages.flatMap((m) => (m.toolName ? [m.toolName] : [])))]
  let dispatched = false
  try {
    signal.throwIfAborted()
    assertNoSecrets(body, [
      provider.apiKey ?? '',
      ...Object.values(provider.headers ?? {}),
      connection?.secret ?? '',
    ])
    if (requestBytes > 512 * 1024)
      throw new Error(
        'Model request exceeds 512 KiB. Narrow the question or clear the conversation.',
      )
    const grant = await options.beforeSend?.(
      {
        host,
        external,
        requestBytes,
        origin: new URL(destination).origin,
        endpoint: destination,
        model: provider.model,
        providerId: provider.id,
        kind: metadata.kind,
        taskId: metadata.taskId,
        categories: options.categories,
        tools: usedTools,
      },
      signal,
    )
    signal.throwIfAborted()
    if (generation !== getConnectionGeneration())
      throw new DOMException('Connection changed', 'AbortError')
    if (!consumeSendGrant(grant)) throw new Error('This model request is not approved.')
    const result = await dispatch(provider, serializedBody, onDelta, signal, () => {
      options.onDispatch?.()
      signal.throwIfAborted()
      if (generation !== getConnectionGeneration())
        throw new DOMException('Connection changed', 'AbortError')
      dispatched = true
      log('attempted')
    })
    log('completed')
    return result
  } catch (error) {
    if (dispatched) log(signal.aborted ? 'cancelled' : 'failed')
    else log(error instanceof ConsentDeclined ? 'declined' : 'not_sent')
    throw error
  }
}

async function dispatch(
  provider: AssistantProvider,
  serializedBody: string,
  onDelta: (text: string) => void,
  signal: AbortSignal,
  onDispatch: () => void,
) {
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
    onDispatch()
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
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    headers: headers(provider),
    body: serializedBody,
    signal,
  })
  if (!res.ok || !res.body) {
    throw new ProviderError(res.status, await errorText(res))
  }

  return readStream(res.body, onDelta, signal)
}
