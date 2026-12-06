export interface SqlDialect {
  base: "standard" | "postgres" | "sqlite" | "mysql"
  keywords?: string[]
  reservedKeywords?: string[]
  types?: string[]
  identifierQuotes?: string
  dollarQuotedStrings?: boolean
  quoteIdentifier?(name: string): string
}

export type TokenKind =
  | "keyword"
  | "type"
  | "identifier"
  | "quoted-identifier"
  | "string"
  | "number"
  | "boolean"
  | "null"
  | "comment"
  | "operator"
  | "punctuation"
  | "other"

export interface TokenSpan {
  from: number
  to: number
  kind: TokenKind
}

export type StatementKind = "read" | "write" | "unknown"

export interface StatementRange {
  from: number
  to: number
  text: string
  kind: StatementKind
}

export interface CompletionContext {
  offset: number
  from: number
  to: number
  prefix: string
  previousKeyword: string | null
  qualifier: string | null
}

export interface SyntaxErrorSpan {
  from: number
  to: number
  message: string
}

export interface TokenizeOptions {
  knownIdentifiers?: ReadonlySet<string>
}

export interface SqlDocument {
  readonly dialect: SqlDialect
  readonly text: string
  applyEdit(from: number, to: number, insert: string): void
  setText(text: string): void
  tokens(options?: TokenizeOptions): TokenSpan[]
  statements(): StatementRange[]
  statementAt(offset: number): StatementRange | null
  completionContext(offset: number): CompletionContext
  errors(): SyntaxErrorSpan[]
}
