import { describe, expect, test } from "bun:test"
import { createSqlDocument, type SqlDialect } from "@rowhound/sql-syntax"
import { createHighlighter } from "../src/editor/highlight"
import { errorOffset, lineAndColumn, statementsToRun } from "../src/editor/statements"
import { findSyntaxError } from "../src/editor/syntax-error"

const SQLITE: SqlDialect = { base: "sqlite" }
const POSTGRES: SqlDialect = { base: "postgres" }

const caret = (offset: number) => ({ anchor: offset, head: offset })

describe("statements to run (#22)", () => {
  const text = "SELECT 1;\n\nSELECT 2;\nDELETE FROM t"
  const doc = createSqlDocument(SQLITE, text)

  test("runs the statement at the caret", () => {
    expect(statementsToRun(doc, caret(13)).map((s) => s.text)).toEqual(["SELECT 2"])
    expect(statementsToRun(doc, caret(text.length))).toEqual([
      { from: 21, to: 34, text: "DELETE FROM t", kind: "write" },
    ])
  })

  test("a caret after the semicolon on the same line belongs to that statement", () => {
    expect(statementsToRun(doc, caret(9)).map((s) => s.text)).toEqual(["SELECT 1"])
  })

  test("blank lines after an unfinished statement still belong to it", () => {
    const unfinished = createSqlDocument(SQLITE, "SELECT 1;\nSELECT 2\n\n  ")
    expect(statementsToRun(unfinished, caret(22)).map((s) => s.text)).toEqual(["SELECT 2"])
  })

  test("a caret between statements runs nothing", () => {
    expect(statementsToRun(doc, caret(10))).toEqual([])
  })

  test("runs only the selected text, in either direction, with offsets in the document", () => {
    const wanted = [
      { from: 11, to: 19, text: "SELECT 2", kind: "read" as const },
      { from: 21, to: 34, text: "DELETE FROM t", kind: "write" as const },
    ]
    expect(statementsToRun(doc, { anchor: 11, head: text.length })).toEqual(wanted)
    expect(statementsToRun(doc, { anchor: text.length, head: 11 })).toEqual(wanted)
  })
})

describe("error positions", () => {
  test("maps a driver's 1-based character position to a line and column of the script", () => {
    const script = "SELECT 1;\nSELECT '😀', nope"
    const statement = { from: 10, text: "SELECT '😀', nope" }
    // PostgreSQL counts characters, so the emoji is one although it is two UTF-16 units.
    const offset = errorOffset(statement, 13)
    expect(script.slice(offset)).toBe("nope")
    expect(lineAndColumn(script, offset)).toEqual({ line: 2, column: 13 })
  })
})

describe("syntax errors", () => {
  test("reports the error of the statement at the caret with document offsets", () => {
    const doc = createSqlDocument(SQLITE, "SELECT 1;\nSELECT FROM t;")
    const error = findSyntaxError(doc, 15)
    expect(doc.text.slice(error!.from, error!.to)).toBe("FROM")
    expect(error!.message.length).toBeGreaterThan(0)
    expect(findSyntaxError(doc, 3)).toBeNull()
  })

  test("uses the PostgreSQL parser for PostgreSQL", () => {
    expect(findSyntaxError(createSqlDocument(POSTGRES, "SELECT 1::int"), 0)).toBeNull()
    expect(findSyntaxError(createSqlDocument(SQLITE, "SELECT 1::int"), 0)).not.toBeNull()
  })
})

describe("highlighter (#22)", () => {
  test("sends every highlight first, then only the part an edit changed", () => {
    const highlighter = createHighlighter(SQLITE)
    const first = highlighter.edit([{ start: 0, end: 0, text: "SELECT 1;\nSELECT 'a';\nSELECT 2;" }])
    expect(first!.highlights[0]).toEqual({ start: 0, end: 6, token: "keyword" })
    expect(first!.highlights.some((h) => h.token === "string")).toBe(true)

    // Change 'a' to 'ab': nothing on the first or the last line is sent again.
    const update = highlighter.edit([{ start: 19, end: 19, text: "b" }])
    expect(highlighter.document.text).toBe("SELECT 1;\nSELECT 'ab';\nSELECT 2;")
    expect(update!.range.start).toBeGreaterThanOrEqual(10)
    expect(update!.range.end).toBeLessThanOrEqual(23)
    expect(update!.highlights).toContainEqual({ start: 17, end: 21, token: "string" })
  })

  test("opening a comment recolours the rest of the script", () => {
    const highlighter = createHighlighter(SQLITE)
    highlighter.edit([{ start: 0, end: 0, text: "SELECT 1;\nSELECT 2;" }])
    const update = highlighter.edit([{ start: 0, end: 0, text: "/*" }])
    expect(update!.highlights).toEqual([{ start: 0, end: 21, token: "comment" }])
    expect(update!.range).toEqual({ start: 0, end: 21 })
  })

  test("applying the updates in order always gives a full re-highlight", () => {
    const pieces = ["SELECT ", "'x' ", "/* ", "*/ ", "12 ", "-- c\n", "\"id\" ", ";\n", "FROM t "]
    let seed = 7
    const random = (max: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % max
    const highlighter = createHighlighter(SQLITE)
    let painted: { start: number; end: number; token: string }[] = []

    for (let step = 0; step < 300; step++) {
      const length = highlighter.document.text.length
      const start = random(length + 1)
      const end = Math.min(length, start + random(6))
      const text = pieces[random(pieces.length)]!
      const delta = text.length - (end - start)
      // What the native editor does to existing highlights when text changes.
      painted = painted.flatMap((h) => {
        if (h.end <= start) return [h]
        if (h.start >= end) return [{ ...h, start: h.start + delta, end: h.end + delta }]
        if (h.start < start && h.end > end) return [{ ...h, end: h.end + delta }]
        if (h.start < start) return [{ ...h, end: start }]
        if (h.end > end) return [{ ...h, start: start + text.length, end: h.end + delta }]
        return []
      })
      const update = highlighter.edit([{ start, end, text }])
      if (update) {
        const { range, highlights } = update
        for (const h of highlights) {
          expect(h.start).toBeGreaterThanOrEqual(range.start)
          expect(h.end).toBeLessThanOrEqual(range.end)
        }
        painted = [
          ...painted.flatMap((h) => [
            ...(h.start < range.start ? [{ ...h, end: Math.min(h.end, range.start) }] : []),
            ...(h.end > range.end ? [{ ...h, start: Math.max(h.start, range.end) }] : []),
          ]),
          ...highlights,
        ].sort((a, b) => a.start - b.start)
      }
      const fresh = createHighlighter(SQLITE)
      const all = fresh.edit([{ start: 0, end: 0, text: highlighter.document.text }])
      expect(painted).toEqual(all?.highlights ?? [])
    }
  })

  test("colours a syntax error without overlapping other highlights, and clears it on the next edit", () => {
    const highlighter = createHighlighter(SQLITE)
    highlighter.edit([{ start: 0, end: 0, text: "SELECT FROM t" }])
    const marked = highlighter.setError({ from: 7, to: 11, message: "bad" })
    expect(marked!.highlights).toEqual([{ start: 7, end: 11, token: "invalid" }])
    const cleared = highlighter.edit([{ start: 13, end: 13, text: " " }])
    expect(cleared!.highlights).toContainEqual({ start: 7, end: 11, token: "keyword" })
  })
})
