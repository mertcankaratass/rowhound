import { MySQL, PostgreSQL, SQLDialect, SQLite, StandardSQL } from "@codemirror/lang-sql"
import { TreeFragment, type Tree } from "@lezer/common"
import type {
  CompletionContext,
  SqlDialect,
  SqlDocument,
  StatementKind,
  StatementRange,
  SyntaxErrorSpan,
  TokenKind,
  TokenSpan,
  TokenizeOptions,
} from "./types.ts"

const READ_VERBS = new Set(["SELECT", "SHOW", "VALUES", "DESCRIBE", "DESC", "TABLE"])

const WRITE_VERBS = new Set([
  "INSERT",
  "UPDATE",
  "DELETE",
  "MERGE",
  "REPLACE",
  "CREATE",
  "ALTER",
  "DROP",
  "TRUNCATE",
  "VACUUM",
  "REINDEX",
  "ATTACH",
  "DETACH",
  "GRANT",
  "REVOKE",
  "COPY",
  "DO",
])

function buildLezerDialect(dialect: SqlDialect): SQLDialect {
  const base =
    dialect.base === "postgres"
      ? PostgreSQL
      : dialect.base === "sqlite"
        ? SQLite
        : dialect.base === "mysql"
          ? MySQL
          : StandardSQL

  const defaultIdentifierQuotes =
    dialect.base === "sqlite" ? "`\"[" : base.spec.identifierQuotes

  const extraKeywords = dialect.keywords?.length
    ? `${base.spec.keywords ?? ""} ${dialect.keywords.join(" ")}`
    : base.spec.keywords

  const extraTypes = dialect.types?.length
    ? `${base.spec.types ?? ""} ${dialect.types.join(" ")}`
    : base.spec.types

  const identifierQuotes = dialect.identifierQuotes ?? defaultIdentifierQuotes
  const doubleDollarQuotedStrings =
    dialect.dollarQuotedStrings ??
    (dialect.base === "postgres" ? true : base.spec.doubleDollarQuotedStrings)

  if (
    extraKeywords === base.spec.keywords &&
    extraTypes === base.spec.types &&
    identifierQuotes === base.spec.identifierQuotes &&
    doubleDollarQuotedStrings === base.spec.doubleDollarQuotedStrings
  ) {
    return base
  }

  return SQLDialect.define({
    ...base.spec,
    ...(extraKeywords !== undefined ? { keywords: extraKeywords } : {}),
    ...(extraTypes !== undefined ? { types: extraTypes } : {}),
    ...(identifierQuotes !== undefined ? { identifierQuotes } : {}),
    ...(doubleDollarQuotedStrings !== undefined ? { doubleDollarQuotedStrings } : {}),
  })
}

function mapNodeNameToTokenKind(nodeName: string): TokenKind | null {
  switch (nodeName) {
    case "Keyword":
      return "keyword"
    case "Type":
      return "type"
    case "Identifier":
    case "SpecialVar":
      return "identifier"
    case "QuotedIdentifier":
      return "quoted-identifier"
    case "String":
    case "Bits":
    case "Bytes":
    case "Builtin":
      return "string"
    case "Number":
      return "number"
    case "Bool":
      return "boolean"
    case "Null":
      return "null"
    case "LineComment":
    case "BlockComment":
      return "comment"
    case "Operator":
    case "ArithOp":
    case "BitOp":
    case "CompareOp":
    case "UpdateOp":
    case "LogicOp":
      return "operator"
    case "Punctuation":
    case "Semi":
    case "ParenL":
    case "ParenR":
    case "BraceL":
    case "BraceR":
    case "BracketL":
    case "BracketR":
    case "(":
    case ")":
    case "[":
    case "]":
    case "{":
    case "}":
    case ".":
    case ",":
    case ";":
      return "punctuation"
    default:
      return null
  }
}

function classifyStatement(text: string, tokens: TokenSpan[]): StatementKind {
  const significant = tokens.filter((t) => t.kind !== "comment")
  if (significant.length === 0) return "unknown"

  const wordAt = (index: number) => {
    const tok = significant[index]
    return tok ? text.slice(tok.from, tok.to).toUpperCase() : ""
  }

  const first = wordAt(0)

  if (first === "PRAGMA") {
    for (let i = 1; i < significant.length; i++) {
      const slice = text.slice(significant[i]!.from, significant[i]!.to)
      if (slice === "=") return "write"
    }
    return "read"
  }

  if (first === "EXPLAIN") {
    let idx = 1
    let isAnalyze = false
    while (idx < significant.length) {
      const w = wordAt(idx)
      if (w === "ANALYZE" || w === "ANALYSE") {
        isAnalyze = true
        idx++
        continue
      }
      if (w === "QUERY" || w === "PLAN" || w === "VERBOSE" || w === "COSTS" || w === "BUFFERS") {
        idx++
        continue
      }
      if (text.slice(significant[idx]!.from, significant[idx]!.to) === "(") {
        let depth = 1
        idx++
        while (idx < significant.length && depth > 0) {
          const ch = text.slice(significant[idx]!.from, significant[idx]!.to)
          if (ch === "(") depth++
          else if (ch === ")") depth--
          else if (ch.toUpperCase() === "ANALYZE" || ch.toUpperCase() === "ANALYSE") {
            isAnalyze = true
          }
          idx++
        }
        continue
      }
      break
    }
    const innerKind = classifyStatement(text, significant.slice(idx))
    if (isAnalyze && innerKind === "write") return "write"
    return innerKind === "unknown" ? "unknown" : "read"
  }

  if (first === "WITH") {
    for (let i = 1; i < significant.length; i++) {
      const tok = significant[i]!
      if (tok.kind === "keyword" || tok.kind === "identifier") {
        const w = text.slice(tok.from, tok.to).toUpperCase()
        if (WRITE_VERBS.has(w)) return "write"
      }
    }
    for (let i = 1; i < significant.length; i++) {
      const tok = significant[i]!
      if (tok.kind === "keyword" || tok.kind === "identifier") {
        const w = text.slice(tok.from, tok.to).toUpperCase()
        if (READ_VERBS.has(w)) return "read"
      }
    }
    return "unknown"
  }

  if (WRITE_VERBS.has(first)) return "write"
  if (READ_VERBS.has(first)) return "read"
  return "unknown"
}

export function createSqlDocument(dialect: SqlDialect, initialText = ""): SqlDocument {
  const lezerDialect = buildLezerDialect(dialect)
  const parser = lezerDialect.language.parser
  const reservedSet = new Set((dialect.reservedKeywords ?? []).map((kw) => kw.toLowerCase()))

  let currentText = initialText
  let tree: Tree = parser.parse(currentText)
  let fragments: readonly TreeFragment[] = TreeFragment.addTree(tree)

  const collectTokens = (options?: TokenizeOptions): TokenSpan[] => {
    const knownLower = options?.knownIdentifiers
      ? new Set(Array.from(options.knownIdentifiers, (name) => name.toLowerCase()))
      : null

    const result: TokenSpan[] = []
    tree.iterate({
      enter(node) {
        // Composite identifiers or containers: descend unless it's a leaf token we map directly.
        const mapped = mapNodeNameToTokenKind(node.name)
        if (mapped === null) {
          return true
        }
        // Only emit if span is non-empty
        if (node.from < node.to) {
          let kind = mapped
          if (kind === "keyword" && knownLower) {
            const lower = currentText.slice(node.from, node.to).toLowerCase()
            if (knownLower.has(lower) && !reservedSet.has(lower)) {
              kind = "identifier"
            }
          }
          result.push({ from: node.from, to: node.to, kind })
        }
        return false
      },
    })
    return result
  }

  const collectStatements = (): StatementRange[] => {
    const allTokens = collectTokens()
    const statements: StatementRange[] = []
    let sliceStart = 0
    let sliceTokens: TokenSpan[] = []

    let beginEndDepth = 0
    let isTriggerStmt = false

    const flush = (sliceEnd: number) => {
      const nonComment = sliceTokens.filter((t) => t.kind !== "comment")
      if (nonComment.length === 0) {
        sliceTokens = []
        beginEndDepth = 0
        isTriggerStmt = false
        return
      }
      const raw = currentText.slice(sliceStart, sliceEnd)
      const leadingTrim = raw.length - raw.trimStart().length
      const trailingTrim = raw.length - raw.trimEnd().length
      const from = sliceStart + leadingTrim
      const to = sliceEnd - trailingTrim
      if (from < to) {
        statements.push({
          from,
          to,
          text: currentText.slice(from, to),
          kind: classifyStatement(currentText, sliceTokens),
        })
      }
      sliceTokens = []
      beginEndDepth = 0
      isTriggerStmt = false
    }

    for (const token of allTokens) {
      const text = currentText.slice(token.from, token.to)
      if (token.kind === "keyword") {
        const upper = text.toUpperCase()
        if (upper === "TRIGGER") {
          const firstNonComment = sliceTokens.find((t) => t.kind !== "comment")
          if (
            firstNonComment &&
            currentText.slice(firstNonComment.from, firstNonComment.to).toUpperCase() === "CREATE"
          ) {
            isTriggerStmt = true
          }
        } else if (isTriggerStmt && upper === "BEGIN") {
          beginEndDepth++
        } else if (isTriggerStmt && upper === "END" && beginEndDepth > 0) {
          beginEndDepth--
        }
      }
      if (token.kind === "punctuation" && text === ";" && beginEndDepth === 0) {
        flush(token.from)
        sliceStart = token.to
      } else {
        sliceTokens.push(token)
      }
    }
    flush(currentText.length)
    return statements
  }

  const doc: SqlDocument = {
    dialect,
    get text() {
      return currentText
    },
    applyEdit(from: number, to: number, insert: string) {
      const safeFrom = Math.max(0, Math.min(from, currentText.length))
      const safeTo = Math.max(safeFrom, Math.min(to, currentText.length))
      currentText = currentText.slice(0, safeFrom) + insert + currentText.slice(safeTo)
      fragments = TreeFragment.applyChanges(fragments, [
        {
          fromA: safeFrom,
          toA: safeTo,
          fromB: safeFrom,
          toB: safeFrom + insert.length,
        },
      ])
      tree = parser.parse(currentText, fragments)
      fragments = TreeFragment.addTree(tree, fragments)
    },
    setText(text: string) {
      currentText = text
      tree = parser.parse(currentText)
      fragments = TreeFragment.addTree(tree)
    },
    tokens(options?: TokenizeOptions): TokenSpan[] {
      return collectTokens(options)
    },
    statements(): StatementRange[] {
      return collectStatements()
    },
    statementAt(offset: number): StatementRange | null {
      const stmts = collectStatements()
      for (const stmt of stmts) {
        if (offset >= stmt.from && offset <= stmt.to) {
          return stmt
        }
      }
      return null
    },
    completionContext(offset: number): CompletionContext {
      const clamped = Math.max(0, Math.min(offset, currentText.length))
      const stmt = doc.statementAt(clamped)
      const rangeStart = stmt?.from ?? 0
      const before = collectTokens().filter(
        (t) => t.from >= rangeStart && t.to <= clamped && t.kind !== "comment",
      )

      let from = clamped
      let prefix = ""
      let idx = before.length - 1
      const last = before[idx]
      if (
        last &&
        last.to === clamped &&
        (last.kind === "identifier" || last.kind === "keyword" || last.kind === "quoted-identifier")
      ) {
        from = last.from
        prefix = currentText.slice(last.from, last.to)
        idx--
      }

      let qualifier: string | null = null
      if (
        idx >= 1 &&
        before[idx]?.kind === "punctuation" &&
        currentText.slice(before[idx]!.from, before[idx]!.to) === "."
      ) {
        const qualTok = before[idx - 1]
        if (qualTok && (qualTok.kind === "identifier" || qualTok.kind === "quoted-identifier")) {
          qualifier = currentText.slice(qualTok.from, qualTok.to)
          idx -= 2
        }
      }

      let previousKeyword: string | null = null
      for (let i = idx; i >= 0; i--) {
        if (before[i]?.kind === "keyword") {
          previousKeyword = currentText.slice(before[i]!.from, before[i]!.to).toUpperCase()
          break
        }
      }

      return {
        offset: clamped,
        from,
        to: clamped,
        prefix,
        previousKeyword,
        qualifier,
      }
    },
    errors(): SyntaxErrorSpan[] {
      // Lezer layer is for highlighting and statement splitting; ANTLR syntax errors are added in #9.
      return []
    },
  }

  return doc
}
