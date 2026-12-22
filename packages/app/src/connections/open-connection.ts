import {
  createDriverError,
  DriverConnection,
  type Driver,
  type SshTunnelFactory,
  type WorkerLike,
} from "@rowhound/driver-api"
import { createSchemaTreeController, type SchemaTreeController } from "../schema/schema-tree"
import { TabSessionManager } from "../session-manager"
import { extractSshTunnelSecrets, type SavedConnection } from "./store"

/** An open connection: its query tabs' sessions and its schema. */
export interface OpenConnection {
  readonly saved: SavedConnection
  readonly driver: Driver
  readonly driverConnection: DriverConnection
  readonly sessions: TabSessionManager
  readonly schema: SchemaTreeController
}

export interface OpenConnectionInput {
  saved: SavedConnection
  driver: Driver
  secrets: Record<string, string>
  createWorker: (driverId: string) => WorkerLike | undefined
  createSshTunnel?: SshTunnelFactory
  /** Called after a tab's session was marked disconnected. */
  onSessionLost: () => void
}

/** Prepares a connection. Its first session, and any SSH tunnel, opens with its first tab. */
export function createOpenConnection(input: OpenConnectionInput): OpenConnection {
  const { saved, driver, secrets } = input
  const useSsh = Boolean(driver.network && saved.ssh?.enabled)
  const driverConnection = new DriverConnection({
    createWorker() {
      const worker = input.createWorker(driver.id)
      if (!worker) throw createDriverError("other", `No worker for driver "${driver.id}"`)
      return worker
    },
    config: saved.config,
    secrets,
    readOnly: saved.readOnly,
    network: driver.network,
    ...(useSsh && saved.ssh
      ? {
          ssh: {
            config: saved.ssh,
            secrets: extractSshTunnelSecrets(secrets),
            createTunnel: input.createSshTunnel,
          },
        }
      : {}),
    onConnectionLost(session, error) {
      sessions.notifySessionLost(session, error)
      input.onSessionLost()
    },
  })
  const sessions = new TabSessionManager(driverConnection)
  return {
    saved,
    driver,
    driverConnection,
    sessions,
    schema: createSchemaTreeController(driverConnection),
  }
}
