// Unified diff parser with line numbers and intra-line highlighting (common prefix/suffix).
import type { DiffLine, DiffSegment } from './protocol'

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/

/**
 * Highlights the changed span between a deleted and an added line using common prefix/suffix.
 * Deliberately O(n) and dependency-free: when a line has several separate edits, it marks from the
 * first differing character to the last one. Switch to a word-level LCS if that proves too coarse.
 */
export function computeInlineSegments(
  oldText: string,
  newText: string
): { oldSegments: DiffSegment[]; newSegments: DiffSegment[] } {
  if (oldText === newText) {
    return {
      oldSegments: oldText ? [{ text: oldText, emph: false }] : [],
      newSegments: newText ? [{ text: newText, emph: false }] : []
    }
  }

  let prefix = 0
  const maxPrefix = Math.min(oldText.length, newText.length)
  while (prefix < maxPrefix && oldText.charCodeAt(prefix) === newText.charCodeAt(prefix)) {
    prefix += 1
  }

  let suffix = 0
  const maxSuffix = Math.min(oldText.length - prefix, newText.length - prefix)
  while (
    suffix < maxSuffix &&
    oldText.charCodeAt(oldText.length - 1 - suffix) ===
      newText.charCodeAt(newText.length - 1 - suffix)
  ) {
    suffix += 1
  }

  const oldMid = oldText.slice(prefix, oldText.length - suffix)
  const newMid = newText.slice(prefix, newText.length - suffix)
  const commonPrefix = oldText.slice(0, prefix)
  const commonSuffix = suffix > 0 ? oldText.slice(oldText.length - suffix) : ''

  // If almost the whole line changed with no meaningful prefix/suffix match,
  // skip emphasis so the entire row isn't highlighted.
  const hasRealAnchor = commonPrefix.trim().length > 0 || commonSuffix.trim().length > 0
  if (!hasRealAnchor) {
    return {
      oldSegments: oldText ? [{ text: oldText, emph: false }] : [],
      newSegments: newText ? [{ text: newText, emph: false }] : []
    }
  }

  const build = (mid: string): DiffSegment[] => {
    const out: DiffSegment[] = []
    if (commonPrefix) out.push({ text: commonPrefix, emph: false })
    if (mid) out.push({ text: mid, emph: true })
    if (commonSuffix) out.push({ text: commonSuffix, emph: false })
    return out
  }

  return { oldSegments: build(oldMid), newSegments: build(newMid) }
}

/** Converts a unified patch from `git show` into structured lines ready to render. */
export function parseUnifiedDiff(rawPatch: string): DiffLine[] {
  const rawLines = rawPatch.split(/\r?\n/)
  const lines: DiffLine[] = []

  let oldLine = 0
  let newLine = 0
  let inHunk = false
  let i = 0

  while (i < rawLines.length) {
    const line = rawLines[i]

    const hunk = HUNK_HEADER_RE.exec(line)
    if (hunk) {
      inHunk = true
      oldLine = Number(hunk[1])
      newLine = Number(hunk[2])
      lines.push({
        kind: 'hunk',
        oldLine: null,
        newLine: null,
        segments: [{ text: line, emph: false }]
      })
      i += 1
      continue
    }

    if (!inHunk) {
      i += 1
      continue
    }

    if (line.startsWith('\\ No newline at end of file')) {
      lines.push({
        kind: 'meta',
        oldLine: null,
        newLine: null,
        segments: [{ text: line, emph: false }]
      })
      i += 1
      continue
    }

    // Contiguous run of deletions followed by additions: pair them for intra-line highlighting.
    if (line.startsWith('-')) {
      const delBlock: { num: number; text: string }[] = []
      while (i < rawLines.length && rawLines[i].startsWith('-')) {
        delBlock.push({ num: oldLine, text: rawLines[i].slice(1) })
        oldLine += 1
        i += 1
      }
      const addBlock: { num: number; text: string }[] = []
      while (i < rawLines.length && rawLines[i].startsWith('+')) {
        addBlock.push({ num: newLine, text: rawLines[i].slice(1) })
        newLine += 1
        i += 1
      }

      const pairCount = Math.min(delBlock.length, addBlock.length)
      const delRendered: DiffLine[] = []
      const addRendered: DiffLine[] = []

      for (let k = 0; k < delBlock.length; k += 1) {
        const d = delBlock[k]
        if (k < pairCount) {
          const { oldSegments, newSegments } = computeInlineSegments(d.text, addBlock[k].text)
          delRendered.push({ kind: 'del', oldLine: d.num, newLine: null, segments: oldSegments })
          addRendered.push({
            kind: 'add',
            oldLine: null,
            newLine: addBlock[k].num,
            segments: newSegments
          })
        } else {
          delRendered.push({
            kind: 'del',
            oldLine: d.num,
            newLine: null,
            segments: d.text ? [{ text: d.text, emph: false }] : []
          })
        }
      }

      for (let k = pairCount; k < addBlock.length; k += 1) {
        const a = addBlock[k]
        addRendered.push({
          kind: 'add',
          oldLine: null,
          newLine: a.num,
          segments: a.text ? [{ text: a.text, emph: false }] : []
        })
      }

      lines.push(...delRendered, ...addRendered)
      continue
    }

    if (line.startsWith('+')) {
      const text = line.slice(1)
      lines.push({
        kind: 'add',
        oldLine: null,
        newLine,
        segments: text ? [{ text, emph: false }] : []
      })
      newLine += 1
      i += 1
      continue
    }

    if (line.startsWith(' ')) {
      const text = line.slice(1)
      lines.push({
        kind: 'ctx',
        oldLine,
        newLine,
        segments: text ? [{ text, emph: false }] : []
      })
      oldLine += 1
      newLine += 1
      i += 1
      continue
    }

    i += 1
  }

  return lines
}
