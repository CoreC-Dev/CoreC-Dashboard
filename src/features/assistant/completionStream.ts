import { z } from 'zod'
import type { ChatTurn } from '@/features/assistant/provider'
import type { ToolCall } from '@/types/assistant'

const packet = z.object({
  error: z.never().optional(),
  choices: z
    .array(
      z.object({
        index: z.literal(0).optional(),
        finish_reason: z.enum(['stop', 'tool_calls']).nullish(),
        delta: z
          .object({
            content: z.string().nullish(),
            refusal: z.null().optional(),
            tool_calls: z
              .array(
                z.object({
                  index: z.number().int().min(0).max(31),
                  id: z.string().optional(),
                  type: z.literal('function').optional(),
                  function: z
                    .object({ name: z.string().optional(), arguments: z.string().optional() })
                    .optional(),
                }),
              )
              .nullish(),
          })
          .nullish(),
      }),
    )
    .max(1),
})

/** A partial or rejected stream is never executable, even when its first tool happens to parse. */
export async function readStream(
  body: ReadableStream<Uint8Array>,
  onDelta: (text: string) => void,
  signal: AbortSignal,
): Promise<ChatTurn> {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const reader = body.getReader()
  const cancel = () => {
    void reader.cancel().catch(() => undefined)
  }
  signal.addEventListener('abort', cancel, { once: true })
  let bytes = 0,
    buffer = '',
    content = ''
  let finished: 'stop' | 'tool_calls' | undefined
  const calls = new Map<number, ToolCall>()
  const invalid = () =>
    new Error(
      'Incomplete or invalid model response. No actions were dispatched from this response.',
    )
  const consume = (line: string): ChatTurn | undefined => {
    line = line.trim()
    if (!line.startsWith('data:')) return
    const data = line.slice(5).trim()
    if (data === '[DONE]') {
      const toolCalls = [...calls.entries()].sort(([i], [j]) => i - j).map(([, c]) => c)
      if (
        (finished && (finished === 'tool_calls') !== !!calls.size) ||
        new Set(toolCalls.map((t) => t.id)).size !== calls.size ||
        toolCalls.some((c, i) => !calls.has(i) || !c.id || !c.name || !c.arguments.trim())
      )
        throw invalid()
      return { content, toolCalls }
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(data)
    } catch {
      throw invalid()
    }
    const res = packet.safeParse(parsed)
    if (!res.success) throw invalid()
    const choice = res.data.choices[0]
    if (!choice) return
    if (finished) throw invalid()
    const { delta, finish_reason } = choice
    if (finish_reason) finished = finish_reason
    if (delta?.content) {
      content += delta.content
      onDelta(delta.content)
    }
    for (const fragment of delta?.tool_calls ?? []) {
      const call = calls.get(fragment.index) ?? { id: '', name: '', arguments: '' }
      if (fragment.id && call.id && fragment.id !== call.id) throw invalid()
      if (fragment.function?.name && call.name && fragment.function.name !== call.name)
        throw invalid()
      if (fragment.id) call.id = fragment.id
      if (fragment.function?.name) call.name = fragment.function.name
      call.arguments += fragment.function?.arguments ?? ''
      calls.set(fragment.index, call)
    }
  }
  try {
    for (;;) {
      signal.throwIfAborted()
      const { value, done } = await reader.read()
      signal.throwIfAborted()
      bytes += value?.byteLength ?? 0
      if (bytes > 1024 * 1024) throw invalid()
      buffer += decoder.decode(value, { stream: !done })
      let nl = buffer.indexOf('\n')
      while (nl !== -1) {
        const result = consume(buffer.slice(0, nl))
        if (result) return result
        buffer = buffer.slice(nl + 1)
        nl = buffer.indexOf('\n')
      }
      if (done) {
        const result = consume(buffer)
        if (result) return result
        throw invalid()
      }
    }
  } finally {
    signal.removeEventListener('abort', cancel)
    cancel()
    reader.releaseLock()
  }
}
