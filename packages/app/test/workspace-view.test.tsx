import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { flush } from "solid-js"
import type { Driver, QueryHandle, Row } from "@rowhound/driver-api"
import type { DataGridProps } from "@solo/solid"
import type { SavedConnection } from "../src/connections/store"
import { DEFAULT_RESULT_LIMITS } from "../src/results/result-set"
import { getShellTheme } from "../src/shell/theme"
import { createWorkspace, type Workspace } from "../src/workspace/workspace"
import { EditorPane, ResultsPane, SchemaPane, StatusLine } from "../src/workspace/WorkspaceView"
import { findByTestId, mountApp, subtreeText, type TestMockRenderer } from "./test-renderer"

/** The props of the grid created last: the mock renderer cannot send native events. */
const grid = vi.hoisted(() => ({ props: null as DataGridProps | null }))

vi.mock("@solo/solid", async (original) => {
  const solo = await original<typeof import("@solo/solid")>()
  return {
    ...solo,
    measureText: (texts: string[]) => texts.map((text) => text.length * 7),
    DataGrid: (props: DataGridProps) => {
      grid.props = props
      return solo.DataGrid(props)
    },
  }
})

function query(sql: string): QueryHandle {
  const total = Number(/^SELECT (\d+)/.exec(sql)?.[1] ?? 0)
  let next = 0
  return {
    async columns() {
      if (sql === "BAD") throw { kind: "other", message: "syntax error at BAD", position: 1 }
      return total > 0 ? [{ name: "id", type: "" }] : []
    },
    async fetch(maxRows) {
      if (next >= total) return null
      const rows: Row[] = []
      while (rows.length < maxRows && next < total) rows.push([{ kind: "integer", value: next++ }])
      return rows
    },
    rowsAffected: async () => 4,
  }
}

const driver: Driver = {
  id: "fake",
  displayName: "Fake",
  connectionFields: [],
  dialect: { base: "sqlite", quoteIdentifier: (name) => `"${name}"` },
  async connect() {
    return {
      introspect: {
        schemas: async () => ["main"],
        objects: async () => [],
        describe: async () => ({ columns: [], indexes: [], constraints: [] }),
      },
      execute: (sql) => query(sql),
      transaction: async () => "idle",
      close: async () => {},
    }
  },
}

const saved: SavedConnection = {
  id: "c1",
  name: "Fake DB",
  driverId: "fake",
  config: {},
  readOnly: false,
  confirmWrites: false,
}

/** Runs the driver behind the real Worker protocol, on this thread. */
async function createInProcessWorker() {
  const { serveDriver } = await import("@rowhound/driver-api")
  return () => {
    const { port1, port2 } = new MessageChannel()
    const stop = serveDriver(driver, port2 as never)
    port1.start()
    port2.start()
    return {
      postMessage: (message: unknown) => port1.postMessage(message),
      addEventListener: (type: string, listener: never) => port1.addEventListener(type, listener),
      removeEventListener: (type: string, listener: never) =>
        port1.removeEventListener(type, listener),
      terminate: () => {
        stop()
        port1.close()
      },
    }
  }
}

describe("workspace panes", () => {
  let workspace: Workspace
  let root: { renderer: TestMockRenderer; unmount: () => void }

  const text = (testId: string) => {
    const element = findByTestId(root.renderer, testId)
    return element && subtreeText(root.renderer, element)
  }

  beforeEach(async () => {
    const createWorker = await createInProcessWorker()
    workspace = createWorkspace({
      drivers: [driver],
      loadSecrets: async () => ({}),
      createWorker: createWorker as never,
      resultLimits: () => DEFAULT_RESULT_LIMITS,
      ask: async () => 0,
    })
    const theme = () => getShellTheme("dark")
    root = mountApp(() => (
      <>
        <SchemaPane workspace={workspace} theme={theme} />
        <EditorPane workspace={workspace} theme={theme} />
        <ResultsPane workspace={workspace} theme={theme} />
        <StatusLine workspace={workspace} theme={theme} />
      </>
    ))
  })

  afterEach(async () => {
    await workspace.closeAll()
    root.unmount()
  })

  async function run(sql: string) {
    const { highlighter } = workspace.activeTab()!
    highlighter.edit([{ start: 0, end: highlighter.document.text.length, text: sql }])
    await workspace.runAll()
    flush()
  }

  test("shows the schema and an editor once connected", async () => {
    expect(text("status-text")).toBe("Ready")
    await workspace.connect(saved)
    flush()
    expect(findByTestId(root.renderer, "schema-node-main")).toBeDefined()
    expect(findByTestId(root.renderer, "sql-editor-tab-1")?.type).toBe("textarea")
    expect(text("query-tab-tab-1")).toBe("Query 1 · Fake DB")
    expect(text("status-text")).toBe("Fake DB")
  })

  test("the grid gets the fetched rows, and one empty row while more can come", async () => {
    await workspace.connect(saved)
    await run("SELECT 700")
    const element = findByTestId(root.renderer, "result-grid")!
    expect(element.customProps.rowCount).toBe(501)
    expect(element.customProps.columns).toEqual([
      { key: "0", title: "id", width: 60, align: "end" },
    ])
    expect(root.renderer.elementCalls).toEqual([
      expect.objectContaining({ id: element.id, method: "setRows" }),
    ])
    expect(text("result-summary")).toMatch(/^500 rows fetched, scroll down for more · \d+ ms$/)

    const outcome = workspace.activeTab()!.view().results[0]!.outcome()
    if (outcome.kind !== "rows") throw new Error(outcome.kind)
    await outcome.rows.fetchPage()
    flush()
    expect(text("result-summary")).toMatch(/^700 rows · /)
    expect(findByTestId(root.renderer, "result-grid")!.customProps.rowCount).toBe(700)
  })

  test("double-clicking a cell opens its whole value", async () => {
    await workspace.connect(saved)
    await run("SELECT 20")
    expect(findByTestId(root.renderer, "cell-viewer-text")).toBeUndefined()
    grid.props!.onCellDoubleClick!({ row: 7, column: 0, x: 0, y: 0 })
    expect(findByTestId(root.renderer, "cell-viewer-text")?.customProps.value).toBe("7")
  })

  test("shows a tab per statement, and an error with its position", async () => {
    await workspace.connect(saved)
    await run("DELETE FROM t;\nBAD")
    expect(text("result-tab-1")).toBe("1: DELETE FROM t")
    expect(text("result-command")).toMatch(/^Done, 4 rows affected · /)
    expect(text("result-error")).toBe("syntax error at BAD (line 2, column 1)")
  })
})
