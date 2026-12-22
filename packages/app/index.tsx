import { createSignal } from "solid-js"
import { createSystemAppearance, render, showAlert } from "@solo/solid"
import type { WorkerLike } from "@rowhound/driver-api"
import { postgresDriver } from "@rowhound/driver-postgres"
import { sqliteDriver } from "@rowhound/driver-sqlite"
import { zovaDriver } from "@rowhound/driver-zova"
// @ts-expect-error Vite `?worker&inline` virtual module
import SqliteWorker from "../driver-sqlite/src/worker.ts?worker&inline"
// @ts-expect-error Vite `?worker&inline` virtual module
import PostgresWorker from "../driver-postgres/src/worker.ts?worker&inline"
// @ts-expect-error Vite `?worker&inline` virtual module
import ZovaWorker from "../driver-zova/src/worker.ts?worker&inline"
import {
  ConnectionManager,
  type ConnectionManagerActions,
} from "./src/connections/ConnectionManager"
import { createConnectionStore, type SavedConnection } from "./src/connections/store"
import { SettingsDialog } from "./src/settings/SettingsDialog"
import {
  createSettingsStore,
  DEFAULT_SETTINGS,
  resultLimits,
  type Settings,
} from "./src/settings/settings"
import { AppShell } from "./src/shell/AppShell"
import { getShellTheme } from "./src/shell/theme"
import { createWorkspace } from "./src/workspace/workspace"
import { EditorPane, ResultsPane, SchemaPane, StatusLine } from "./src/workspace/WorkspaceView"

const DRIVERS = [sqliteDriver, postgresDriver, zovaDriver] as const

function createWorkerForDriver(driverId: string): WorkerLike | undefined {
  if (driverId === "sqlite") {
    return new SqliteWorker() as unknown as WorkerLike
  }
  if (driverId === "postgres") {
    return new PostgresWorker() as unknown as WorkerLike
  }
  if (driverId === "zova") {
    return new ZovaWorker() as unknown as WorkerLike
  }
  return undefined
}

function RowhoundApp() {
  const store = createConnectionStore()
  const [connections, setConnections] = createSignal<SavedConnection[]>([])

  // Load and migrate connections.json on startup (#19).
  void store
    .load()
    .then(setConnections)
    .catch((error) => {
      console.error("Failed to load connections.json:", error)
    })

  const settingsStore = createSettingsStore()
  let settings: Settings = DEFAULT_SETTINGS
  try {
    settings = settingsStore.load()
  } catch (error) {
    console.error("Failed to load settings.json, using the defaults:", error)
  }
  const [settingsOpen, setSettingsOpen] = createSignal(false)

  const workspace = createWorkspace({
    drivers: DRIVERS,
    loadSecrets: store.loadSecrets,
    createWorker: createWorkerForDriver,
    resultLimits: () => resultLimits(settings),
    ask: (options) => showAlert({ ...options, level: "warning" }),
  })
  const appearance = createSystemAppearance()
  const theme = () => getShellTheme(appearance())
  let connectionActions: ConnectionManagerActions | undefined

  return (
    <AppShell
      appearance={appearance}
      handlers={{
        onNewConnection: () => connectionActions?.newConnection(),
        onOpenDatabaseFile: () => connectionActions?.openDatabaseFiles(),
        onOpenSettings: () => setSettingsOpen(true),
        onNewQueryTab: () => void workspace.newTab(),
        onRunStatement: () => void workspace.runStatement(),
        onRunAllStatements: () => void workspace.runAll(),
        onCancelQuery: () => void workspace.cancel(),
        onCommitTransaction: () => void workspace.commit(),
        onRollbackTransaction: () => void workspace.rollback(),
      }}
      availability={{
        canRunQuery: () => workspace.activeTab()?.view().running === false,
        canCancelQuery: () => workspace.activeTab()?.view().running === true,
        canManageTransaction: () => {
          const view = workspace.activeTab()?.view()
          return Boolean(view && !view.running && view.session.transactionState !== "idle")
        },
      }}
      connections={
        <ConnectionManager
          drivers={DRIVERS}
          store={store}
          connections={connections()}
          onConnectionsChange={setConnections}
          createWorkerForDriver={createWorkerForDriver}
          onConnect={(connection) => void workspace.connect(connection)}
          onReady={(actions) => {
            connectionActions = actions
          }}
        />
      }
      schema={<SchemaPane workspace={workspace} theme={theme} />}
      editor={<EditorPane workspace={workspace} theme={theme} />}
      results={<ResultsPane workspace={workspace} theme={theme} />}
      status={<StatusLine workspace={workspace} theme={theme} />}
      dialogs={
        <SettingsDialog
          open={settingsOpen()}
          settings={settings}
          onSave={(next) => {
            settingsStore.save(next)
            settings = next
          }}
          onClose={() => setSettingsOpen(false)}
          theme={theme}
        />
      }
    />
  )
}

render(() => <RowhoundApp />, {
  appId: "org.octacity.rowhound",
  title: "Rowhound",
  width: 1200,
  height: 800,
})
