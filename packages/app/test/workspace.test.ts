import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { WorkerLike } from "@rowhound/driver-api"
import { sqliteDriver } from "@rowhound/driver-sqlite"
import type { SavedConnection } from "../src/connections/store"
import { DEFAULT_RESULT_LIMITS, type ResultLimits } from "../src/results/result-set"
import { createWorkspace, type AskOptions, type Workspace } from "../src/workspace/workspace"

const sqliteWorkerUrl = new URL("../../driver-sqlite/src/worker.ts", import.meta.url).href

let dir: string
let workspace: Workspace
let questions: AskOptions[]
let answer: string
let resultLimits: ResultLimits

function saved(overrides: Partial<SavedConnection> = {}): SavedConnection {
  return {
    id: "c1",
    name: "Test",
    driverId: "sqlite",
    config: { path: join(dir, "test.sqlite"), busyTimeout: "100" },
    readOnly: false,
    confirmWrites: false,
    ...overrides,
  }
}

/** Runs `sql` in the active tab as if it were the whole script. */
async function run(sql: string) {
  const tab = workspace.activeTab()!
  const { document } = tab.highlighter
  tab.highlighter.edit([{ start: 0, end: document.text.length, text: sql }])
  await workspace.runAll()
  return tab.view().results
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "rowhound-workspace-"))
  const db = new Database(join(dir, "test.sqlite"))
  db.run("CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT)")
  db.run("INSERT INTO t VALUES (1, 'a'), (2, NULL)")
  db.close()
  questions = []
  answer = ""
  resultLimits = DEFAULT_RESULT_LIMITS
  workspace = createWorkspace({
    drivers: [sqliteDriver],
    loadSecrets: async () => ({}),
    createWorker: () => new Worker(sqliteWorkerUrl) as unknown as WorkerLike,
    resultLimits: () => resultLimits,
    async ask(options) {
      questions.push(options)
      return options.buttons.indexOf(answer)
    },
  })
})

afterEach(async () => {
  await workspace.closeAll()
  rmSync(dir, { recursive: true, force: true })
})

describe("connections", () => {
  test("opens a connection with a query tab and its schema", async () => {
    await workspace.connect(saved())
    expect(workspace.tabs().map((tab) => tab.title)).toEqual(["Query 1"])
    const { schema } = workspace.activeTab()!.connection
    expect(schema.state().schemas).toContain("main")
    await schema.toggleSchema("main")
    expect(schema.state().objectsBySchema.main!.map((object) => object.name)).toContain("t")
  })

  test("connecting again shows the open tab instead of opening another", async () => {
    await Promise.all([workspace.connect(saved()), workspace.connect(saved())])
    await workspace.connect(saved())
    expect(workspace.tabs().length).toBe(1)
  })

  test("reports why a connection failed and leaves nothing open", async () => {
    await workspace.connect(saved({ config: { path: join(dir, "missing", "x.sqlite") } }))
    expect(workspace.tabs()).toEqual([])
    expect(workspace.connectError()).toContain("Test: ")
    expect(workspace.connectError()).not.toContain("[object Object]")
  })

  test("reports a driver that is not available", async () => {
    await workspace.connect(saved({ driverId: "nope" }))
    expect(workspace.connectError()).toBe('Test: No driver named "nope"')
  })

  test("closing the last tab closes the connection", async () => {
    await workspace.connect(saved())
    const { driverConnection } = workspace.activeTab()!.connection
    await workspace.newTab()
    expect(workspace.tabs().map((tab) => tab.title)).toEqual(["Query 1", "Query 2"])
    await workspace.closeTab(workspace.activeTab()!)
    expect(workspace.activeTab()!.title).toBe("Query 1")
    await workspace.closeTab(workspace.activeTab()!)
    expect(workspace.activeTab()).toBeNull()
    expect(driverConnection.openSessionCount).toBe(0)
  })
})

describe("running statements", () => {
  test("gives each statement its own result", async () => {
    await workspace.connect(saved())
    const results = await run("SELECT * FROM t; INSERT INTO t VALUES (3, 'c'); SELECT count(*) FROM t")
    expect(results.map((result) => result.outcome().kind)).toEqual(["rows", "command", "rows"])
    const [first, second] = results.map((result) => result.outcome())
    expect(first).toMatchObject({ kind: "rows" })
    if (first!.kind === "rows") {
      expect(first!.rows.columns.map((column) => column.name)).toEqual(["id", "name"])
      expect(first!.rows.view()).toMatchObject({ rowCount: 2, state: "complete" })
    }
    expect(second).toMatchObject({ kind: "command", rowsAffected: 1 })
    expect(workspace.activeTab()!.view().activeResult).toBe(results[2]!)
  })

  test("a query without rows still shows its columns", async () => {
    await workspace.connect(saved())
    const [result] = await run("SELECT * FROM t WHERE id = 99")
    const outcome = result!.outcome()
    expect(outcome.kind === "rows" && outcome.rows.columns.length).toBe(2)
  })

  test("stops at the first error", async () => {
    await workspace.connect(saved())
    const results = await run("SELECT 1; SELECT * FROM nope; SELECT 2")
    expect(results.map((result) => result.outcome().kind)).toEqual(["rows", "error"])
    const outcome = results[1]!.outcome()
    expect(outcome.kind === "error" && outcome.message).toContain("no such table: nope")
    expect(workspace.activeTab()!.view().running).toBe(false)
  })

  test("asks before writes when the connection says so", async () => {
    await workspace.connect(saved({ confirmWrites: true }))
    answer = "Cancel"
    expect(await run("DELETE FROM t")).toEqual([])
    expect(questions[0]!.detail).toContain("DELETE FROM t")
    answer = "Run"
    expect((await run("DELETE FROM t")).length).toBe(1)
    await run("SELECT 1")
    expect(questions.length).toBe(2)
  })

  test("cancels a running query and stays usable", async () => {
    await workspace.connect(saved())
    const endless =
      "WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n) SELECT count(*) FROM n"
    const running = run(endless)
    await Bun.sleep(100)
    expect(workspace.activeTab()!.view().running).toBe(true)
    await workspace.cancel()
    const [result] = await running
    expect(result!.outcome()).toMatchObject({ kind: "error", message: "Cancelled" })
    expect((await run("SELECT 1"))[0]!.outcome().kind).toBe("rows")
  })

  test("cancelling closes earlier unfinished results, which the new session cannot continue", async () => {
    await workspace.connect(saved())
    const many = "WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n WHERE x < 2000)"
    const running = run(
      `${many} SELECT x FROM n; WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n) SELECT count(*) FROM n`,
    )
    await Bun.sleep(100)
    await workspace.cancel()
    const outcome = (await running)[0]!.outcome()
    if (outcome.kind !== "rows") throw new Error(outcome.kind)
    await outcome.rows.fetchPage()
    expect(outcome.rows.view()).toMatchObject({ rowCount: 500, state: "closed" })
  })

  test("a later statement closes an unfinished result, which keeps its rows", async () => {
    await workspace.connect(saved())
    const results = await run(
      `CREATE TABLE many AS WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n WHERE x < 2000) SELECT x FROM n;
       SELECT x FROM many; DROP TABLE many`,
    )
    expect(results.map((result) => result.outcome().kind)).toEqual(["command", "rows", "command"])
    const outcome = results[1]!.outcome()
    if (outcome.kind !== "rows") throw new Error(outcome.kind)
    await outcome.rows.fetchPage()
    expect(outcome.rows.view()).toMatchObject({ rowCount: 500, state: "closed", error: null })
  })

  test("a run uses the result limits set at that time", async () => {
    await workspace.connect(saved())
    const many =
      "WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n WHERE x < 2000) SELECT x FROM n"
    resultLimits = { rows: 100, bytes: 1e6 }
    const limited = (await run(many))[0]!.outcome()
    if (limited.kind !== "rows") throw new Error(limited.kind)
    await limited.rows.fetchPage()
    resultLimits = DEFAULT_RESULT_LIMITS
    const full = (await run(many))[0]!.outcome()
    if (full.kind !== "rows") throw new Error(full.kind)
    expect(limited.rows.view()).toMatchObject({ rowCount: 100, state: "row-limit" })
    expect(limited.rows.limits.rows).toBe(100)
    expect(full.rows.view()).toMatchObject({ rowCount: 500, state: "partial" })
  })

  test("says when cancelling lost an open transaction", async () => {
    await workspace.connect(saved())
    await run("BEGIN; INSERT INTO t VALUES (9, 'x')")
    expect(workspace.activeTab()!.view().session.transactionState).toBe("open")
    const running = run(
      "WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n) SELECT count(*) FROM n",
    )
    await Bun.sleep(100)
    await workspace.cancel()
    await running
    expect(workspace.activeTab()!.view().session.transactionState).toBe("idle")
    expect(workspace.notice()).toContain("transaction was rolled back")
  })

  test("runs a generated query in the empty tab, then in a new one", async () => {
    await workspace.connect(saved())
    await workspace.openQuery("SELECT * FROM t LIMIT 100;")
    expect(workspace.tabs().length).toBe(1)
    expect(workspace.activeTab()!.view().results[0]!.outcome().kind).toBe("rows")
    await workspace.openQuery("SELECT 2;")
    expect(workspace.tabs().length).toBe(2)
    expect(workspace.activeTab()!.highlighter.document.text).toBe("SELECT 2;")
  })
})

describe("transactions", () => {
  test("commits and rolls back the active tab", async () => {
    await workspace.connect(saved())
    await run("BEGIN; DELETE FROM t")
    await workspace.rollback()
    expect(workspace.activeTab()!.view().session.transactionState).toBe("idle")
    await run("BEGIN; DELETE FROM t WHERE id = 1")
    await workspace.commit()
    const [result] = await run("SELECT id FROM t")
    const outcome = result!.outcome()
    expect(outcome.kind === "rows" && outcome.rows.rows.length).toBe(1)
  })

  test("closing a tab with an open transaction asks what to do with it", async () => {
    await workspace.connect(saved())
    await workspace.newTab()
    await run("BEGIN; DELETE FROM t WHERE id = 1")
    answer = "Cancel"
    await workspace.closeTab(workspace.activeTab()!)
    expect(workspace.tabs().length).toBe(2)
    expect(questions[0]!.buttons).toEqual(["Commit", "Roll back", "Cancel"])
    answer = "Commit"
    await workspace.closeTab(workspace.activeTab()!)
    expect(workspace.tabs().length).toBe(1)
    const [result] = await run("SELECT id FROM t")
    const outcome = result!.outcome()
    expect(outcome.kind === "rows" && outcome.rows.rows.length).toBe(1)
  })
})
