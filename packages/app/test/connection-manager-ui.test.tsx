import { describe, expect, test } from "vitest"
import { createSignal, flush } from "solid-js"
import { flushMutations, type SystemAppearance } from "@solo/solid"
import type { Driver } from "@rowhound/driver-api"
import { findByTestId, mountApp, subtreeText } from "./test-renderer"
import {
  ConnectionManager,
  type ConnectionManagerActions,
} from "../src/connections/ConnectionManager"
import type { ConnectionFolder, ConnectionStore, SavedConnection } from "../src/connections/store"
import { AppShell } from "../src/shell/AppShell"
import { getShellTheme } from "../src/shell/theme"

const mockSqliteDriver: Driver = {
  id: "sqlite",
  displayName: "SQLite",
  connectionFields: [
    { name: "path", label: "Database file", kind: "file", required: true },
    { name: "busyTimeout", label: "Busy timeout (ms)", kind: "number", defaultValue: "5000" },
  ],
  dialect: {
    base: "sqlite",
    quoteIdentifier: (n) => `"${n}"`,
  },
  async createDatabase() {},
  async connect() {
    throw new Error("not used in UI render test")
  },
}

const mockPgDriver: Driver = {
  id: "postgres",
  displayName: "PostgreSQL",
  connectionFields: [
    { name: "host", label: "Host", kind: "text", required: true, defaultValue: "localhost" },
    { name: "password", label: "Password", kind: "password" },
  ],
  secretFields: ["password"],
  network: { hostField: "host", portField: "port" },
  dialect: {
    base: "postgres",
    quoteIdentifier: (n) => `"${n}"`,
  },
  async connect() {
    throw new Error("not used in UI render test")
  },
}

function createFakeStore(
  initial: SavedConnection[],
  folders: ConnectionFolder[] = [],
): ConnectionStore {
  let list = [...initial]
  return {
    filePath: "/tmp/connections.json",
    async load() {
      return [...list]
    },
    async saveConnection(conn) {
      const idx = list.findIndex((c) => c.id === conn.id)
      if (idx === -1) list.push(conn)
      else list[idx] = conn
    },
    async loadSecrets() {
      return {}
    },
    async loadFolders() {
      return [...folders]
    },
    async saveFolder() {},
    async deleteFolder() {},
    async deleteConnection(id) {
      list = list.filter((c) => c.id !== id)
    },
  }
}

describe("ConnectionManager UI (#19)", () => {
  test("lists connections in the sidebar and opens the form in a dialog", () => {
    const saved: SavedConnection = {
      id: "conn-1",
      name: "Local DB",
      driverId: "sqlite",
      config: { path: "/tmp/local.sqlite" },
      label: "DEV",
      readOnly: true,
      confirmWrites: false,
    }
    const [connections, setConnections] = createSignal<SavedConnection[]>([saved])
    const [appearance] = createSignal<SystemAppearance>("dark")
    const store = createFakeStore([saved])
    let actions: ConnectionManagerActions | undefined

    const root = mountApp(() => (
      <AppShell
        appearance={appearance}
        platform="linux"
        connections={(compact) => (
          <ConnectionManager
            compact={compact()}
            theme={() => getShellTheme(appearance())}
            onReady={(ready) => {
              actions = ready
            }}
            drivers={[mockSqliteDriver, mockPgDriver]}
            store={store}
            connections={connections()}
            onConnectionsChange={setConnections}
          />
        )}
      />
    ))

    try {
      const mgr = findByTestId(root.renderer, "connection-manager")
      expect(mgr).toBeDefined()
      expect(mgr?.events.has("fileDrop")).toBe(true)

      // Saved connection row shows its label, name, read-only state and Edit button
      const item = findByTestId(root.renderer, "connection-item-conn-1")
      expect(item).toBeDefined()
      const itemText = subtreeText(root.renderer, item!)
      expect(itemText).toContain("DEV")
      expect(itemText).toContain("Local DB")
      expect(itemText).toContain("SQLite, read-only")
      expect(findByTestId(root.renderer, "edit-connection-conn-1")).toBeDefined()
      expect(findByTestId(root.renderer, "new-connection-button")).toBeDefined()
      expect(findByTestId(root.renderer, "open-db-file-button")).toBeDefined()

      // The form is closed until it is asked for
      expect(findByTestId(root.renderer, "connection-form")).toBeUndefined()
      actions?.newConnection()
      flush()
      flushMutations(root.renderer)

      // Interactive <input> elements are wired with onChange listeners
      const nameInput = findByTestId(root.renderer, "connection-name-input")
      expect(nameInput?.type).toBe("input")
      expect(nameInput?.events.has("change")).toBe(true)

      const pathInput = findByTestId(root.renderer, "field-input-path")
      expect(pathInput?.type).toBe("input")
      expect(pathInput?.events.has("change")).toBe(true)
      expect(findByTestId(root.renderer, "field-browse-path")).toBeDefined()

      // A new connection can be tested and saved, but there is nothing to delete yet
      expect(findByTestId(root.renderer, "test-connection-button")).toBeDefined()
      expect(findByTestId(root.renderer, "save-connection-button")).toBeDefined()
      expect(findByTestId(root.renderer, "delete-connection-button")).toBeUndefined()
    } finally {
      root.unmount()
    }
  })

  test("groups connections in folders and shows only logos when compact", async () => {
    const connection = (id: string, folderId?: string): SavedConnection => ({
      id,
      name: `Database ${id}`,
      driverId: "sqlite",
      config: {},
      ...(folderId ? { folderId } : {}),
      readOnly: false,
      confirmWrites: false,
    })
    const connections = [
      connection("loose"),
      connection("open", "f1"),
      connection("hidden", "f2"),
      connection("orphan", "gone"),
    ]
    const [compact, setCompact] = createSignal(false)
    const root = mountApp(() => (
      <ConnectionManager
        theme={() => getShellTheme("dark")}
        compact={compact()}
        drivers={[mockSqliteDriver]}
        store={createFakeStore(connections, [
          { id: "f1", name: "Work", closed: false },
          { id: "f2", name: "Archive", closed: true },
        ])}
        connections={connections}
        onConnectionsChange={() => {}}
      />
    ))
    try {
      await new Promise((resolve) => setTimeout(resolve, 0))
      const work = findByTestId(root.renderer, "connection-folder-f1")
      expect(subtreeText(root.renderer, work!)).toContain("Work")
      expect(subtreeText(root.renderer, work!)).toContain("Database open")
      expect(work?.events.has("drop")).toBe(true)
      expect(findByTestId(root.renderer, "connection-folder-f2")).toBeDefined()
      expect(findByTestId(root.renderer, "connect-connection-hidden")).toBeUndefined()
      // A connection whose folder is missing stays reachable.
      expect(findByTestId(root.renderer, "connect-connection-orphan")).toBeDefined()

      setCompact(true)
      const row = findByTestId(root.renderer, "connect-connection-open")
      expect(row).toBeDefined()
      expect(subtreeText(root.renderer, row!)).toBe("")
      expect(findByTestId(root.renderer, "database-logo-sqlite")).toBeDefined()
    } finally {
      root.unmount()
    }
  })

  test("offers a new database file only for drivers that can create one", () => {
    let actions: ConnectionManagerActions | undefined
    const root = mountApp(() => (
      <ConnectionManager
        theme={() => getShellTheme("dark")}
        onReady={(ready) => {
          actions = ready
        }}
        drivers={[mockSqliteDriver, mockPgDriver]}
        store={createFakeStore([])}
        connections={[]}
        onConnectionsChange={() => {}}
      />
    ))
    try {
      expect(findByTestId(root.renderer, "new-db-file-button")).toBeDefined()
      expect(findByTestId(root.renderer, "create-database-sqlite")).toBeUndefined()
      actions?.newDatabaseFile()
      flush()
      flushMutations(root.renderer)
      expect(findByTestId(root.renderer, "create-database-sqlite")).toBeDefined()
      expect(findByTestId(root.renderer, "create-database-postgres")).toBeUndefined()
    } finally {
      root.unmount()
    }
  })
})
