import {
  createDriverError,
  isDriverError,
  type DriverConnection,
  type DriverError,
  type DriverQueryHandle,
  type DriverSession,
  type TransactionState,
} from "@rowhound/driver-api"

export type TabSessionState = "connecting" | "ready" | "running" | "disconnected"
export type CommitMode = "auto" | "manual"

export interface TabSessionSnapshot {
  tabId: string
  title: string
  state: TabSessionState
  commitMode: CommitMode
  transactionState: TransactionState
  transactionLost: boolean
  lastError: DriverError | null
}

export interface TabCloseCheck {
  needsConfirmation: boolean
  transactionState: TransactionState
}

interface InternalTabRecord {
  tabId: string
  title: string
  state: TabSessionState
  commitMode: CommitMode
  transactionState: TransactionState
  transactionLost: boolean
  lastError: DriverError | null
  session: DriverSession | null
  closingPromise: Promise<void> | null
}

export class TabSessionManager {
  private readonly tabs = new Map<string, InternalTabRecord>()

  constructor(private readonly connection: DriverConnection) {}

  listTabs(): TabSessionSnapshot[] {
    return Array.from(this.tabs.values(), (rec) => this.toSnapshot(rec))
  }

  getTab(tabId: string): TabSessionSnapshot | null {
    const rec = this.tabs.get(tabId)
    return rec ? this.toSnapshot(rec) : null
  }

  async openTab(tabId: string, title: string): Promise<TabSessionSnapshot> {
    if (this.tabs.has(tabId)) {
      return this.toSnapshot(this.tabs.get(tabId)!)
    }

    const record: InternalTabRecord = {
      tabId,
      title,
      state: "connecting",
      commitMode: "auto",
      transactionState: "idle",
      transactionLost: false,
      lastError: null,
      session: null,
      closingPromise: null,
    }
    this.tabs.set(tabId, record)

    try {
      const session = await this.connection.openSession()
      record.session = session
      record.state = "ready"
      record.transactionState = (await session.transaction()) ?? "idle"
      return this.toSnapshot(record)
    } catch (error) {
      this.tabs.delete(tabId)
      throw error
    }
  }

  setCommitMode(tabId: string, mode: CommitMode): void {
    const rec = this.requireTab(tabId)
    rec.commitMode = mode
  }

  async execute(tabId: string, sql: string, params?: unknown[]): Promise<DriverQueryHandle> {
    const rec = this.requireTab(tabId)
    if (!rec.session || rec.state === "disconnected") {
      throw createDriverError("connection-lost", `Tab "${rec.title}" is disconnected`)
    }

    rec.state = "running"
    rec.lastError = null
    try {
      if (rec.commitMode === "manual" && rec.transactionState === "idle") {
        await rec.session.execute("BEGIN")
        rec.transactionState = (await rec.session.transaction()) ?? "open"
      }

      const handle = await rec.session.execute(sql, params)
      rec.transactionState = (await rec.session.transaction()) ?? rec.transactionState
      rec.state = "ready"
      return handle
    } catch (error) {
      if (isDriverError(error) && error.kind === "connection-lost") {
        this.handleConnectionLost(tabId, error)
      } else {
        rec.state = "ready"
        if (rec.session) {
          rec.transactionState =
            (await rec.session.transaction().catch(() => null)) ?? rec.transactionState
        }
        rec.lastError = isDriverError(error)
          ? error
          : createDriverError("other", error instanceof Error ? error.message : String(error))
      }
      throw error
    }
  }

  async commit(tabId: string): Promise<void> {
    const rec = this.requireTab(tabId)
    if (!rec.session || rec.state === "disconnected") {
      throw createDriverError("connection-lost", `Tab "${rec.title}" is disconnected`)
    }
    await rec.session.execute("COMMIT")
    rec.transactionState = (await rec.session.transaction()) ?? "idle"
  }

  async rollback(tabId: string): Promise<void> {
    const rec = this.requireTab(tabId)
    if (!rec.session || rec.state === "disconnected") {
      throw createDriverError("connection-lost", `Tab "${rec.title}" is disconnected`)
    }
    await rec.session.execute("ROLLBACK")
    rec.transactionState = (await rec.session.transaction()) ?? "idle"
  }

  checkClose(tabId: string): TabCloseCheck {
    const rec = this.requireTab(tabId)
    return {
      needsConfirmation: rec.transactionState === "open" || rec.transactionState === "failed",
      transactionState: rec.transactionState,
    }
  }

  async closeTab(tabId: string, resolution?: "commit" | "rollback"): Promise<void> {
    const rec = this.tabs.get(tabId)
    if (!rec) return

    try {
      if (rec.session && rec.state !== "disconnected") {
        if (resolution === "commit" && rec.transactionState === "open") {
          await rec.session.execute("COMMIT").catch(() => undefined)
        } else if (
          resolution === "rollback" &&
          (rec.transactionState === "open" || rec.transactionState === "failed")
        ) {
          await rec.session.execute("ROLLBACK").catch(() => undefined)
        }
        await rec.session.close()
      }
    } finally {
      rec.session = null
      this.tabs.delete(tabId)
    }
  }

  handleConnectionLost(tabId: string, error: DriverError): void {
    const rec = this.tabs.get(tabId)
    if (!rec) return
    const hadOpenTx = rec.transactionState === "open" || rec.transactionState === "failed"
    const oldSession = rec.session
    rec.session = null
    rec.state = "disconnected"
    rec.transactionState = "idle"
    rec.transactionLost = hadOpenTx
    rec.lastError = error
    rec.closingPromise = oldSession ? oldSession.close().catch(() => undefined) : null
  }

  async reconnectTab(tabId: string): Promise<TabSessionSnapshot> {
    const rec = this.requireTab(tabId)
    if (rec.closingPromise) {
      await rec.closingPromise
      rec.closingPromise = null
    }
    if (rec.session) {
      await rec.session.close().catch(() => undefined)
      rec.session = null
    }
    rec.state = "connecting"
    const session = await this.connection.openSession()
    rec.session = session
    rec.state = "ready"
    rec.transactionState = (await session.transaction()) ?? "idle"
    rec.transactionLost = false
    rec.lastError = null
    return this.toSnapshot(rec)
  }

  private requireTab(tabId: string): InternalTabRecord {
    const rec = this.tabs.get(tabId)
    if (!rec) {
      throw createDriverError("other", `Unknown tab session: ${tabId}`)
    }
    return rec
  }

  private toSnapshot(rec: InternalTabRecord): TabSessionSnapshot {
    return {
      tabId: rec.tabId,
      title: rec.title,
      state: rec.state,
      commitMode: rec.commitMode,
      transactionState: rec.transactionState,
      transactionLost: rec.transactionLost,
      lastError: rec.lastError,
    }
  }
}
