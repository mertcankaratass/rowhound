import { createSqlDocument, type SqlDocument, type StatementRange } from "@rowhound/sql-syntax"
import type { TextSelection } from "@solo/solid"

/**
 * The statement the caret is in. A caret after a statement's `;`, on the same
 * line, still belongs to that statement. So does one after a statement with no
 * `;` yet, below any blank lines.
 */
export function statementAtCaret(document: SqlDocument, offset: number): StatementRange | null {
  const inside = document.statementAt(offset)
  if (inside) return inside
  const previous = document.statements().findLast((statement) => statement.to < offset)
  return previous && /^\s*(;[^\n]*)?$/.test(document.text.slice(previous.to, offset)) ? previous : null
}

/** The selected statements, or the one at the caret when nothing is selected. */
export function statementsToRun(document: SqlDocument, selection: TextSelection): StatementRange[] {
  const start = Math.min(selection.anchor, selection.head)
  const end = Math.max(selection.anchor, selection.head)
  if (start === end) {
    const statement = statementAtCaret(document, start)
    return statement ? [statement] : []
  }
  return createSqlDocument(document.dialect, document.text.slice(start, end))
    .statements()
    .map((statement) => ({ ...statement, from: statement.from + start, to: statement.to + start }))
}

/** The script offset of a driver's error position: 1-based, in characters of the statement. */
export function errorOffset(statement: { from: number; text: string }, position: number): number {
  const before = Array.from(statement.text).slice(0, Math.max(0, position - 1))
  return statement.from + before.join("").length
}

export function lineAndColumn(text: string, offset: number): { line: number; column: number } {
  const lines = text.slice(0, offset).split("\n")
  return { line: lines.length, column: Array.from(lines.at(-1)!).length + 1 }
}
