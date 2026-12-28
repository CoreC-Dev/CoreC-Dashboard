/** One line of the complete YAML review, with one-based source positions. */
export interface DiffLine {
  type: 'equal' | 'added' | 'removed'
  text: string
  oldLineNo: number | null
  newLineNo: number | null
}

function removalFirst(oldLines: string[], newLines: string[]) {
  let start = 0
  while (start < oldLines.length && oldLines[start] === newLines[start]) start++

  let oldEnd = oldLines.length
  let newEnd = newLines.length
  while (oldEnd > start && newEnd > start && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
    oldEnd--
    newEnd--
  }

  // A common suffix adds the same constant to every LCS length inside this window.
  // Keep one row of lengths and one bit per cell for a strictly better insertion.
  const width = newEnd - start
  const stride = Math.ceil(width / 8)
  const insert = new Uint8Array((oldEnd - start) * stride)
  const lengths = new Uint32Array(width + 1)
  for (let i = oldEnd - 1; i >= start; i--) {
    const row = (i - start) * stride
    let diagonal = 0
    for (let col = width - 1; col >= 0; col--) {
      const below = lengths[col]
      if (oldLines[i] === newLines[start + col]) {
        lengths[col] = diagonal + 1
      } else if (lengths[col + 1] > below) {
        lengths[col] = lengths[col + 1]
        insert[row + (col >>> 3)] |= 1 << (col & 7)
      }
      diagonal = below
    }
  }

  return (i: number, j: number) => {
    // At either edge the shorter tail is a subsequence of the longer one.
    // Match duplicates at their first opportunity, not at a fixed suffix offset.
    if (i >= oldEnd || j >= newEnd) return oldLines.length - i > newLines.length - j
    const col = j - start
    return (insert[(i - start) * stride + (col >>> 3)] & (1 << (col & 7))) === 0
  }
}

/** Follow equal lines immediately and remove before adding on LCS ties. */
export function computeLcsDiff(oldStr: string, newStr: string): DiffLine[] {
  const oldLines = oldStr.split('\n')
  const newLines = newStr.split('\n')
  const removeFirst = removalFirst(oldLines, newLines)
  const result: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < oldLines.length || j < newLines.length) {
    if (oldLines[i] === newLines[j]) {
      result.push({ type: 'equal', text: oldLines[i], oldLineNo: i + 1, newLineNo: j + 1 })
      i++
      j++
    } else if (removeFirst(i, j)) {
      result.push({ type: 'removed', text: oldLines[i], oldLineNo: i + 1, newLineNo: null })
      i++
    } else {
      result.push({ type: 'added', text: newLines[j], oldLineNo: null, newLineNo: j + 1 })
      j++
    }
  }
  return result
}
