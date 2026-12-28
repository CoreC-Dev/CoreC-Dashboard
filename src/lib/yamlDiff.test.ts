import { describe, expect, it } from 'vitest'
import { computeLcsDiff, type DiffLine } from '@/lib/yamlDiff'

/** Full suffix-LCS table, including the unchanged portions of both documents. */
function referenceDiff(before: string, after: string): DiffLine[] {
  const a = before.split('\n')
  const b = after.split('\n')
  const dp = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }

  const lines: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      lines.push({ type: 'equal', text: a[i], oldLineNo: i + 1, newLineNo: j + 1 })
      i++
      j++
    } else if (j === b.length || (i < a.length && dp[i + 1][j] >= dp[i][j + 1])) {
      lines.push({ type: 'removed', text: a[i], oldLineNo: i + 1, newLineNo: null })
      i++
    } else {
      lines.push({ type: 'added', text: b[j], oldLineNo: null, newLineNo: j + 1 })
      j++
    }
  }
  return lines
}

describe('computeLcsDiff', () => {
  it('matches every full-table decision on short documents with duplicates and blank lines', () => {
    const alphabet = ['', 'a', 'b']
    const documents = [...alphabet]
    for (const a of alphabet) {
      for (const b of alphabet) {
        documents.push(`${a}\n${b}`)
        for (const c of alphabet) documents.push(`${a}\n${b}\n${c}`)
      }
    }
    for (const before of documents) {
      for (const after of documents) {
        expect(computeLcsDiff(before, after), JSON.stringify([before, after])).toEqual(
          referenceDiff(before, after),
        )
      }
    }
  })

  it.each([
    ['head\nr\nz', 'head\nx\nr\ny\nr\nz'],
    ['a\r\n  # 注释\n\n\t\n', 'a\n  # 注释\r\n\t\n\n'],
    ['head\na\nb\na\nb\nend', 'head\nb\na\nb\na\nend'],
    ['head\nx\ny\nz\ntail', 'head\n0\n1\n2\n3\n4\n5\n6\n7\nx\n8\n9\ny\n10\ntail'],
  ])('preserves hunk order and exact positions in both directions: %j → %j', (a, b) => {
    expect(computeLcsDiff(a, b)).toEqual(referenceDiff(a, b))
    expect(computeLcsDiff(b, a)).toEqual(referenceDiff(b, a))
  })

  it('returns the entire review for one changed line in a large repeated YAML list', () => {
    const rows = Array.from({ length: 8192 }, (_, i) => `- metric: ${i % 7}`)
    const before = `${rows.join('\n')}\n`
    const index = rows.length / 2
    const original = rows[index]
    rows[index] = '- metric: 42'
    const after = `${rows.join('\n')}\n`
    const lines = computeLcsDiff(before, after)
    expect(lines).toHaveLength(rows.length + 2)
    expect(lines.filter((l) => l.type !== 'equal')).toEqual([
      { type: 'removed', text: original, oldLineNo: index + 1, newLineNo: null },
      { type: 'added', text: rows[index], oldLineNo: null, newLineNo: index + 1 },
    ])
    const source = (position: 'oldLineNo' | 'newLineNo') =>
      lines.flatMap((line) => (line[position] === null ? [] : [line.text])).join('\n')
    expect(source('oldLineNo')).toBe(before)
    expect(source('newLineNo')).toBe(after)
  })
})
