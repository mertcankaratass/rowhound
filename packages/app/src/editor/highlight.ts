import {
  createSqlDocument,
  type SqlDialect,
  type SqlDocument,
  type SyntaxErrorSpan,
  type TokenKind,
} from "@rowhound/sql-syntax"
import type { HighlightToken, TextEdit, TextHighlight } from "@solo/solid"

const TOKEN_COLOURS: Partial<Record<TokenKind, HighlightToken>> = {
  keyword: "keyword",
  type: "typeName",
  "quoted-identifier": "variable",
  string: "string",
  number: "number",
  boolean: "boolean",
  null: "constant",
  comment: "comment",
  operator: "operator",
  punctuation: "punctuation",
}

/** Highlights to replace inside `range`; both use offsets in the current text. */
export interface HighlightUpdate {
  range: { start: number; end: number }
  highlights: TextHighlight[]
}

export interface Highlighter {
  /** The editor's text, kept in step by `edit`. */
  readonly document: SqlDocument
  /** Applies an `onChange` event's edits, in order, and clears the marked error. */
  edit(edits: readonly TextEdit[]): HighlightUpdate | null
  /** Colours a syntax error's token, or clears it with `null`. */
  setError(error: SyntaxErrorSpan | null): HighlightUpdate | null
}

function sameHighlight(a: TextHighlight, b: TextHighlight, shift: number): boolean {
  return a.start + shift === b.start && a.end + shift === b.end && a.token === b.token
}

/** Solo rejects overlapping highlights, so the error replaces what it covers. */
function markError(highlights: TextHighlight[], error: SyntaxErrorSpan): TextHighlight[] {
  const { from: start, to: end } = error
  if (start >= end) return highlights
  const before = highlights
    .filter((h) => h.start < start)
    .map((h) => (h.end > start ? { ...h, end: start } : h))
  const after = highlights
    .filter((h) => h.end > end)
    .map((h) => (h.start < end ? { ...h, start: end } : h))
  return [...before, { start, end, token: "invalid" }, ...after]
}

/**
 * Highlights a script incrementally: each update holds only the span whose
 * colours changed, because the native editor moves the others with the text.
 */
export function createHighlighter(dialect: SqlDialect): Highlighter {
  const document = createSqlDocument(dialect)
  let sent: TextHighlight[] = []

  function update(
    error: SyntaxErrorSpan | null,
    edited: { start: number; end: number; delta: number } | null,
  ): HighlightUpdate | null {
    let next: TextHighlight[] = []
    for (const { from, to, kind } of document.tokens()) {
      const token = TOKEN_COLOURS[kind]
      if (token) next.push({ start: from, end: to, token })
    }
    if (error) next = markError(next, error)

    const previous = sent
    sent = next

    // Highlights before the edited span kept their place and those after it
    // moved by `delta`. Skip the ones that still match, from both ends.
    const start = edited?.start ?? Infinity
    const end = edited?.end ?? -Infinity
    const delta = edited?.delta ?? 0
    const shortest = Math.min(previous.length, next.length)
    let head = 0
    while (head < shortest && next[head]!.end <= start && sameHighlight(previous[head]!, next[head]!, 0)) {
      head++
    }
    let tail = 0
    while (
      tail < shortest - head &&
      next[next.length - 1 - tail]!.start >= end &&
      sameHighlight(previous[previous.length - 1 - tail]!, next[next.length - 1 - tail]!, delta)
    ) {
      tail++
    }
    if (head + tail === previous.length && head + tail === next.length) return null

    return {
      range: {
        start: head > 0 ? next[head - 1]!.end : 0,
        end: tail > 0 ? next[next.length - tail]!.start : document.text.length,
      },
      highlights: next.slice(head, next.length - tail),
    }
  }

  return {
    document,
    edit(edits) {
      let start = Infinity
      let end = -Infinity
      let delta = 0
      for (const edit of edits) {
        const editEnd = edit.start + edit.text.length
        const change = edit.text.length - (edit.end - edit.start)
        // Move the span edited so far past this edit, then cover both.
        if (end >= edit.end) end += change
        else if (end > edit.start) end = editEnd
        start = Math.min(start, edit.start)
        end = Math.max(end, editEnd)
        delta += change
        document.applyEdit(edit.start, edit.end, edit.text)
      }
      return update(null, { start, end, delta })
    },
    setError: (error) => update(error, null),
  }
}
