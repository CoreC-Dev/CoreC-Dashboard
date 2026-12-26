import {
  COLLECTION_STYLE,
  dump,
  EVENT_ID,
  getScalarValue,
  parseEvents,
  SCALAR_STYLE,
} from 'js-yaml'
import { configEqual, jsonDeepEqual } from '@/lib/configHelpers'
import { parseConfigYaml } from '@/lib/configYaml'
import type { CoreCConfig } from '@/types/config'

/** Edit only changed source spans. An unsupported layout or an inexact round trip
 * returns null; callers must retain the original instead of assuming a lossless dump. */
export function patchConfigSource(source: string, target: CoreCConfig): string | null {
  try {
    const original = parseConfigYaml(source)
    if (configEqual(original, target)) return source
    const events = parseEvents(source, {})
    const edits: { start: number; end: number; text: string }[] = []
    const eol = source.includes('\r\n') ? '\r\n' : '\n'
    let i = 1 // document start
    // POP has no offset. Track the end of the last value, including flow delimiters.
    let end = 0
    function closeFlow(delimiter: string) {
      const close = /(?:[\s,]|#[^\n]*\n)*([}\]])/y
      close.lastIndex = end
      if (close.exec(source)?.[1] !== delimiter) return false
      end = close.lastIndex
      return true
    }
    function walk(before: unknown, after: unknown): boolean {
      const event = events[i++]
      if (event.type === EVENT_ID.SCALAR) {
        const quoted =
          event.style === SCALAR_STYLE.DOUBLE_QUOTED || event.style === SCALAR_STYLE.SINGLE_QUOTED
        end = event.valueEnd + Number(quoted)
        if (before === after) return true
        if (event.valueStart < 0 || event.style >= SCALAR_STYLE.LITERAL_BLOCK) return false
        const text = dump(after, {
          lineWidth: -1,
          flowLevel: 0,
          forceQuotes: quoted,
          quoteStyle: event.style === SCALAR_STYLE.DOUBLE_QUOTED ? 'double' : 'single',
        }).trimEnd()
        edits.push({
          start: event.valueStart - Number(quoted),
          end: event.valueEnd + Number(quoted),
          text,
        })
        return true
      }
      if (event.type === EVENT_ID.ALIAS) {
        end = event.anchorEnd
        return jsonDeepEqual(before, after)
      }
      if (event.type === EVENT_ID.SEQUENCE) {
        if (!Array.isArray(before) || !Array.isArray(after) || before.length > after.length)
          return false
        end = event.start + 1
        const extra = after.slice(before.length)
        for (const [index, value] of before.entries()) {
          // Never rewrite earlier rows as a different item to simulate an insertion.
          if (
            extra.length &&
            !jsonDeepEqual(value, after[index]) &&
            (!value?.name || value.name !== after[index]?.name)
          )
            return false
          if (!walk(value, after[index])) return false
        }
        if (events[i++].type !== EVENT_ID.POP) return false
        if (event.style === COLLECTION_STYLE.FLOW) {
          const start = end
          if (!closeFlow(']')) return false
          if (extra.length) {
            const items = dump(extra, { flowLevel: 0, lineWidth: -1 }).trim().slice(1, -1)
            edits.push({ start, end: start, text: (before.length ? ', ' : '') + items })
          }
        } else if (extra.length) {
          if (end <= event.start) return false
          const indent = ' '.repeat(event.start - source.lastIndexOf('\n', event.start - 1) - 1)
          const newline = source.indexOf('\n', end - 1)
          const start = newline < 0 ? source.length : newline - Number(source[newline - 1] === '\r')
          const items = dump(extra, { lineWidth: -1 })
            .slice(0, -1)
            .replaceAll('\n', eol + indent)
          edits.push({ start, end: start, text: eol + indent + items })
        }
        return true
      }
      if (event.type !== EVENT_ID.MAPPING || !before || !after || Array.isArray(after)) return false
      end = event.start + 1
      const prev = before as Record<string, unknown>
      const next = after as Record<string, unknown>
      while (events[i].type !== EVENT_ID.POP) {
        const key = events[i++]
        if (key.type !== EVENT_ID.SCALAR) return false
        const name = getScalarValue(source, key)
        if (!Object.hasOwn(next, name) || !walk(prev[name], next[name])) return false
      }
      i++
      if (event.style === COLLECTION_STYLE.FLOW && !closeFlow('}')) return false
      const added = Object.entries(next).filter(([name]) => !Object.hasOwn(prev, name))
      if (added.length) {
        const values = Object.fromEntries(added)
        if (event.style === COLLECTION_STYLE.FLOW) {
          const text = dump(values, { flowLevel: 0, lineWidth: -1 }).trim().slice(1, -1)
          const start = event.start + 1
          edits.push({ start, end: start, text: text + (Object.keys(prev).length ? ', ' : '') })
        } else {
          const start = event.start
          const indent = ' '.repeat(start - source.lastIndexOf('\n', start - 1) - 1)
          const text = dump(values, { lineWidth: -1 }).replaceAll('\n', eol + indent)
          edits.push({ start, end: start, text })
        }
      }
      return true
    }
    if (!walk(original, target)) return null
    let result = source
    for (const { start, end, text } of edits.sort((a, b) => b.start - a.start)) {
      result = result.slice(0, start) + text + result.slice(end)
    }
    return configEqual(parseConfigYaml(result), target) ? result : null
  } catch {
    return null
  }
}
