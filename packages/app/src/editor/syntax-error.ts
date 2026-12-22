import {
  parsePostgreSQL,
  parseSQLite,
  type SqlDocument,
  type SyntaxErrorSpan,
} from "@rowhound/sql-syntax"
import { statementAtCaret } from "./statements"

/** The first syntax error of the statement at the caret, with offsets in the script. */
export function findSyntaxError(document: SqlDocument, offset: number): SyntaxErrorSpan | null {
  const statement = statementAtCaret(document, offset)
  if (!statement) return null
  const { base } = document.dialect
  const parse = base === "postgres" ? parsePostgreSQL : base === "sqlite" ? parseSQLite : null
  const error = parse?.(statement.text).errors[0]
  return error
    ? { ...error, from: error.from + statement.from, to: error.to + statement.from }
    : null
}
