import { createSignal, type Accessor } from "solid-js"
import {
  createDriverError,
  toDriverError,
  type Driver,
  type DriverError,
  type DriverQueryHandle,
  type SshTunnelFactory,
  type WorkerLike,
} from "@rowhound/driver-api"
import type { StatementRange } from "@rowhound/sql-syntax"
import type { TextareaController } from "@solo/solid"
import { createOpenConnection, type OpenConnection } from "../connections/open-connection"
import { SSH_SECRET_FIELDS, type SavedConnection } from "../connections/store"
import { createHighlighter, type Highlighter } from "../editor/highlight"
import { errorOffset, lineAndColumn, statementsToRun } from "../editor/statements"
import { createResultSet, type ResultLimits, type ResultSet } from "../results/result-set"
import { describeBusyLock, evaluateQuerySafeguards } from "../safeguards"
import type { TabSessionSnapshot } from "../session-manager"

export type StatementOutcome =
  | { kind: "running" }
  | { kind: "rows"; rows: ResultSet; durationMs: number }
  | { kind: "command"; rowsAffected: number | null; durationMs: number }
  | { kind: "error"; message: string; durationMs: number }

/** What one statement of a run gave. */
export interface StatementResult {
  readonly sql: string
  outcome: Accessor<StatementOutcome>
}

export interface TabView {
  running: boolean
  session: TabSessionSnapshot
  /** The latest run, one result per statement. */
  results: readonly StatementResult[]
  activeResult: StatementResult | null
}

export interface QueryTab {
  readonly id: string
  readonly title: string
  readonly connection: OpenConnection
  /** Holds the script, kept in step with the editor. */
  readonly highlighter: Highlighter
  /** The mounted editor, set by its component. */
  editor: TextareaController | null
  view: Accessor<TabView>
}

export interface AskOptions {
  message: string
  detail: string
  buttons: string[]
}

export interface WorkspaceOptions {
  drivers: readonly Driver[]
  loadSecrets: (connectionId: string, fields: readonly string[]) => Promise<Record<string, string>>
  createWorker: (driverId: string) => WorkerLike | undefined
  createSshTunnel?: SshTunnelFactory
  /** The limits for the next result. */
  resultLimits: () => ResultLimits
  /** Shows a question and resolves to the index of the clicked button. */
  ask: (options: AskOptions) => Promise<number>
}

export interface Workspace {
  tabs: Accessor<readonly QueryTab[]>
  activeTab: Accessor<QueryTab | null>
  /** Why the last attempt to connect failed. */
  connectError: Accessor<string | null>
  /** A short message about the last action, for the status bar. */
  notice: Accessor<string | null>
  /** Shows a saved connection's open tab, or connects and opens one. */
  connect(saved: SavedConnection): Promise<void>
  activate(tab: QueryTab): void
  newTab(): Promise<void>
  /** Runs a generated query in the active tab if it is empty, otherwise in a new one. */
  openQuery(sql: string): Promise<void>
  closeTab(tab: QueryTab): Promise<void>
  reconnect(tab: QueryTab): Promise<void>
  showResult(tab: QueryTab, result: StatementResult): void
  /** Runs the selection, or the statement at the caret. */
  runStatement(): Promise<void>
  runAll(): Promise<void>
  cancel(): Promise<void>
  commit(): Promise<void>
  rollback(): Promise<void>
  /** Closes every connection without asking. */
  closeAll(): Promise<void>
}

/** A tab with the state its view signal publishes. */
interface TabRecord extends QueryTab {
  running: boolean
  results: StatementResult[]
  activeResult: StatementResult | null
  /** The results that may still fetch. */
  openRows: ResultSet[]
  /** The statement now running, for Cancel. */
  handle: DriverQueryHandle | null
  cancelled: boolean
  publish(): void
}

const CONFIRM_TEXT_LIMIT = 500

export function createWorkspace(options: WorkspaceOptions): Workspace {
  // Plain state is the source of truth, because a signal shows a new value
  // only after Solid's next flush. Signals carry it to the views.
  let tabs: TabRecord[] = []
  let active: TabRecord | null = null
  let lastTabId = 0
  const connecting = new Set<string>()

  const [tabsView, setTabsView] = createSignal<readonly QueryTab[]>([])
  const [activeView, setActiveView] = createSignal<QueryTab | null>(null)
  const [connectError, setConnectError] = createSignal<string | null>(null)
  const [notice, setNotice] = createSignal<string | null>(null)

  function publishTabs() {
    setTabsView([...tabs])
    setActiveView(active)
  }

  function activate(tab: TabRecord) {
    active = tab
    publishTabs()
  }

  async function openTab(connection: OpenConnection): Promise<TabRecord> {
    const used = new Set(tabs.map((tab) => tab.title))
    let number = 1
    while (used.has(`Query ${number}`)) number++
    const title = `Query ${number}`
    const id = `tab-${++lastTabId}`

    let session = await connection.sessions.openTab(id, title)
    const snapshot = (): TabView => ({
      running: tab.running,
      session,
      results: [...tab.results],
      activeResult: tab.activeResult,
    })
    const tab: TabRecord = {
      id,
      title,
      connection,
      highlighter: createHighlighter(connection.driver.dialect),
      editor: null,
      running: false,
      results: [],
      activeResult: null,
      openRows: [],
      handle: null,
      cancelled: false,
      view: () => view(),
      publish() {
        session = connection.sessions.getTab(id) ?? session
        setView(snapshot())
      },
    }
    const [view, setView] = createSignal<TabView>(snapshot())
    tabs = [...tabs, tab]
    activate(tab)
    return tab
  }

  async function connect(saved: SavedConnection): Promise<void> {
    const open = tabs.find((tab) => tab.connection.saved.id === saved.id)
    if (open) {
      if (active?.connection !== open.connection) activate(open)
      return
    }
    if (connecting.has(saved.id)) return
    connecting.add(saved.id)
    setConnectError(null)
    setNotice(`Connecting to ${saved.name}…`)

    let connection: OpenConnection | null = null
    try {
      const driver = options.drivers.find((candidate) => candidate.id === saved.driverId)
      if (!driver) throw new Error(`No driver named "${saved.driverId}"`)
      const secrets = await options.loadSecrets(saved.id, [
        ...(driver.secretFields ?? []),
        ...SSH_SECRET_FIELDS,
      ])
      const opened = createOpenConnection({
        saved,
        driver,
        secrets,
        createWorker: options.createWorker,
        createSshTunnel: options.createSshTunnel,
        onSessionLost() {
          for (const tab of tabs) if (tab.connection === opened) tab.publish()
        },
      })
      connection = opened
      await openTab(opened)
      setNotice(null)
      await opened.schema.loadSchemas()
    } catch (error) {
      setNotice(null)
      setConnectError(`${saved.name}: ${toDriverError(error).message}`)
      await connection?.driverConnection.close().catch(() => undefined)
    } finally {
      connecting.delete(saved.id)
    }
  }

  async function newTab(): Promise<void> {
    if (!active) {
      setNotice("Connect to a database first")
      return
    }
    try {
      await openTab(active.connection)
      setNotice(null)
    } catch (error) {
      setNotice(toDriverError(error).message)
    }
  }

  function errorMessage(tab: TabRecord, statement: StatementRange, error: DriverError): string {
    if (tab.cancelled && error.kind === "cancelled") return "Cancelled"
    const { sessions } = tab.connection
    const message = describeBusyLock(error, tab.id, sessions.listTabs())
    if (error.position === undefined) return message
    const offset = errorOffset(statement, error.position)
    const { line, column } = lineAndColumn(tab.highlighter.document.text, offset)
    return `${message} (line ${line}, column ${column})`
  }

  /**
   * Stops the tab's results from fetching. Needed before its session is
   * replaced, where an old query's number may belong to a new query.
   */
  function closeResults(tab: TabRecord) {
    for (const rows of tab.openRows) rows.close()
    tab.openRows = []
  }

  /** Runs one statement up to its first page. Returns whether it succeeded. */
  async function runOne(tab: TabRecord, statement: StatementRange): Promise<boolean> {
    const [outcome, setOutcome] = createSignal<StatementOutcome>({ kind: "running" })
    const result: StatementResult = { sql: statement.text, outcome }
    tab.results.push(result)
    tab.activeResult = result
    tab.publish()

    const started = performance.now()
    const durationMs = () => performance.now() - started
    try {
      const handle = await tab.connection.sessions.execute(tab.id, statement.text, {
        isWrite: statement.kind !== "read",
      })
      tab.handle = handle
      if (tab.cancelled) await handle.cancel()
      // The Worker forgets a query when a fetch finds its end, so read the columns first.
      const columns = await handle.columns()
      if (columns.length === 0) {
        const rowsAffected = await handle.rowsAffected()
        setOutcome({ kind: "command", rowsAffected, durationMs: durationMs() })
        return true
      }
      const rows = createResultSet(columns, handle, options.resultLimits())
      tab.openRows.push(rows)
      const { state, rowCount, error } = await rows.fetchPage()
      if (error) throw error
      if (state === "closed" && rowCount === 0) throw createDriverError("cancelled", "Cancelled")
      setOutcome({ kind: "rows", rows, durationMs: durationMs() })
      return true
    } catch (cause) {
      const message = errorMessage(tab, statement, toDriverError(cause))
      setOutcome({ kind: "error", message, durationMs: durationMs() })
      return false
    } finally {
      tab.handle = null
      tab.publish()
    }
  }

  async function run(tab: TabRecord, statements: readonly StatementRange[]): Promise<void> {
    if (tab.running) {
      setNotice("A query is already running in this tab")
      return
    }
    // Claimed before the question below, so that a second run cannot start meanwhile.
    tab.running = true
    tab.cancelled = false
    setNotice(null)
    try {
      const { requiresConfirmation, flaggedStatements } = evaluateQuerySafeguards(
        statements,
        tab.connection.saved,
      )
      if (requiresConfirmation) {
        const text = flaggedStatements.map((statement) => statement.text).join(";\n")
        const clicked = await options.ask({
          message: `Run this on ${tab.connection.saved.name}?`,
          detail:
            text.length > CONFIRM_TEXT_LIMIT ? `${text.slice(0, CONFIRM_TEXT_LIMIT)}…` : text,
          buttons: ["Run", "Cancel"],
        })
        if (clicked !== 0) return
      }

      closeResults(tab)
      tab.results = []
      const hadTransaction = tab.connection.sessions.getTab(tab.id)!.transactionState !== "idle"
      for (const statement of statements) {
        if (!(await runOne(tab, statement)) || tab.cancelled) break
      }
      const { transactionState } = tab.connection.sessions.getTab(tab.id)!
      if (tab.cancelled && hadTransaction && transactionState === "idle") {
        setNotice("Cancelling restarted the session, so its open transaction was rolled back")
      }
    } finally {
      tab.running = false
      tab.publish()
    }
  }

  async function runActive(select: (tab: TabRecord) => StatementRange[], empty: string) {
    if (!active) {
      setNotice("Connect to a database first")
      return
    }
    const statements = select(active)
    if (statements.length === 0) setNotice(empty)
    else await run(active, statements)
  }

  async function openQuery(sql: string): Promise<void> {
    if (!active) return
    let tab = active
    if (tab.running || tab.highlighter.document.text !== "") {
      await newTab()
      if (active === tab) return
      tab = active
    }
    if (tab.editor) {
      // The editor's change event brings the text into the highlighter.
      tab.editor.applyEdits(tab.editor.revision(), [{ start: 0, end: 0, text: sql }])
    } else {
      tab.highlighter.edit([{ start: 0, end: 0, text: sql }])
    }
    await run(tab, [{ from: 0, to: sql.length, text: sql, kind: "read" }])
  }

  async function closeTab(tab: TabRecord): Promise<void> {
    if (tab.running) {
      setNotice(`${tab.title} is running a query. Cancel it before closing the tab.`)
      return
    }
    const { connection } = tab
    const { needsConfirmation, transactionState } = connection.sessions.checkClose(tab.id)
    let resolution: "commit" | "rollback" | undefined
    if (needsConfirmation) {
      // A failed transaction can only be rolled back.
      const buttons =
        transactionState === "open" ? ["Commit", "Roll back", "Cancel"] : ["Roll back", "Cancel"]
      const clicked = await options.ask({
        message: `${tab.title} has an open transaction`,
        detail: "Closing the tab ends the transaction.",
        buttons,
      })
      if (buttons[clicked] === "Commit") resolution = "commit"
      else if (buttons[clicked] === "Roll back") resolution = "rollback"
      else return
    }
    try {
      await connection.sessions.closeTab(tab.id, resolution)
    } catch (error) {
      setNotice(toDriverError(error).message)
      if (connection.sessions.getTab(tab.id)) {
        // The commit failed, so the tab stays open.
        tab.publish()
        return
      }
    }

    const index = tabs.indexOf(tab)
    tabs = tabs.filter((other) => other !== tab)
    if (active === tab) active = tabs[Math.max(0, index - 1)] ?? null
    publishTabs()
    if (!tabs.some((other) => other.connection === connection)) {
      await connection.driverConnection.close().catch(() => undefined)
    }
  }

  async function endTransaction(action: "commit" | "rollback"): Promise<void> {
    const tab = active
    if (!tab || tab.running) return
    try {
      await tab.connection.sessions[action](tab.id)
      setNotice(action === "commit" ? "Transaction committed" : "Transaction rolled back")
    } catch (error) {
      setNotice(toDriverError(error).message)
    }
    tab.publish()
  }

  return {
    tabs: tabsView,
    activeTab: activeView,
    connectError,
    notice,
    connect,
    activate: (tab) => activate(tab as TabRecord),
    newTab,
    openQuery,
    closeTab: (tab) => closeTab(tab as TabRecord),
    async reconnect(tab) {
      closeResults(tab as TabRecord)
      try {
        await tab.connection.sessions.reconnectTab(tab.id)
        setNotice(null)
      } catch (error) {
        setNotice(toDriverError(error).message)
      }
      ;(tab as TabRecord).publish()
    },
    showResult(tab, result) {
      const record = tab as TabRecord
      record.activeResult = result
      record.publish()
    },
    runStatement: () =>
      runActive((tab) => {
        const selection = tab.editor?.getSelections().at(-1) ?? { anchor: 0, head: 0 }
        return statementsToRun(tab.highlighter.document, selection)
      }, "No statement at the caret"),
    runAll: () => runActive((tab) => tab.highlighter.document.statements(), "Nothing to run"),
    async cancel() {
      const tab = active
      if (!tab?.running) return
      tab.cancelled = true
      closeResults(tab)
      try {
        await tab.handle?.cancel()
      } catch (error) {
        setNotice(toDriverError(error).message)
      }
    },
    commit: () => endTransaction("commit"),
    rollback: () => endTransaction("rollback"),
    async closeAll() {
      const connections = new Set(tabs.map((tab) => tab.connection))
      tabs = []
      active = null
      publishTabs()
      for (const connection of connections) {
        await connection.driverConnection.close().catch(() => undefined)
      }
    },
  }
}
