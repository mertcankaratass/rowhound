import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DriverConnection } from "@rowhound/driver-api"
import { TabSessionManager } from "../src/session-manager.ts"

const sqliteWorkerUrl = new URL("../../driver-sqlite/src/worker.ts", import.meta.url).href
const tempDirs: string[] = []

function makeDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "rowhound-sessmgr-"))
  tempDirs.push(dir)
  return join(dir, "test.sqlite")
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe("TabSessionManager (#28)", () => {
  test("tracks tab session state, enforces cap, supports manual-commit, close confirmation, and reconnect", async () => {
    const dbPath = makeDbPath()
    const conn = new DriverConnection({
      createWorker: () => new Worker(sqliteWorkerUrl),
      config: { path: dbPath, busyTimeout: "500" },
      secrets: {},
      maxSessions: 2,
    })

    const manager = new TabSessionManager(conn)

    const tab1 = await manager.openTab("tab-1", "Main Query")
    expect(tab1.state).toBe("ready")
    expect(tab1.transactionState).toBe("idle")
    expect(tab1.commitMode).toBe("auto")

    await manager.openTab("tab-2", "Scratchpad")

    // Third tab hits session cap
    await expect(manager.openTab("tab-3", "Overflow")).rejects.toMatchObject({
      kind: "busy",
    })

    // Setup table in auto-commit mode
    await (await manager.execute("tab-1", "CREATE TABLE items (id INTEGER PRIMARY KEY)")).rowsAffected()
    expect(manager.getTab("tab-1")?.transactionState).toBe("idle")

    // Switch tab-1 to manual-commit mode: first statement automatically starts a transaction
    manager.setCommitMode("tab-1", "manual")
    const insertHandle = await manager.execute("tab-1", "INSERT INTO items VALUES (1)", {
      isWrite: true,
    })
    // Before the lazy handle executes, hasUncommittedWrite is still false
    expect(manager.getTab("tab-1")?.hasUncommittedWrite).toBe(false)
    await insertHandle.rowsAffected()
    expect(manager.getTab("tab-1")?.transactionState).toBe("open")
    expect(manager.getTab("tab-1")?.hasUncommittedWrite).toBe(true)

    // Closing a tab with an open transaction requires confirmation
    expect(manager.checkClose("tab-1")).toEqual({
      needsConfirmation: true,
      transactionState: "open",
    })

    // Rollback closes the transaction cleanly
    await manager.rollback("tab-1")
    expect(manager.getTab("tab-1")?.transactionState).toBe("idle")
    expect(manager.getTab("tab-1")?.hasUncommittedWrite).toBe(false)
    expect(manager.checkClose("tab-1")).toEqual({
      needsConfirmation: false,
      transactionState: "idle",
    })

    // Simulate connection-lost while a transaction is open -> records transactionLost and never auto-retries
    await (await manager.execute("tab-1", "INSERT INTO items VALUES (2)", { isWrite: true })).rowsAffected()
    expect(manager.getTab("tab-1")?.transactionState).toBe("open")
    manager.handleConnectionLost("tab-1", { kind: "connection-lost", message: "sleep disconnect" })

    const disconnected = manager.getTab("tab-1")!
    expect(disconnected.state).toBe("disconnected")
    expect(disconnected.transactionLost).toBe(true)

    // Explicit reconnect opens a fresh session and clears disconnected state
    await manager.reconnectTab("tab-1")
    const reconnected = manager.getTab("tab-1")!
    expect(reconnected.state).toBe("ready")
    expect(reconnected.transactionState).toBe("idle")
    expect(reconnected.transactionLost).toBe(false)

    // If reconnectTab fails (e.g. connection closed), tab returns to disconnected instead of staying connecting
    await manager.closeTab("tab-2")
    await conn.close()
    manager.handleConnectionLost("tab-1", { kind: "connection-lost", message: "gone" })
    await expect(manager.reconnectTab("tab-1")).rejects.toMatchObject({ kind: "connection-lost" })
    expect(manager.getTab("tab-1")?.state).toBe("disconnected")
    expect(manager.getTab("tab-1")?.lastError?.kind).toBe("connection-lost")

    await manager.closeTab("tab-1")
  })
})
