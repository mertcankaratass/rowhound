import { createSignal, For, Show, type Accessor } from "solid-js"
import { Button, Dialog, Select, selectFiles, Switch, Text, View } from "@solo/solid"
import type { Driver, SshTunnelFactory, WorkerLike } from "@rowhound/driver-api"
import { CONNECTION_COLOURS, type ConnectionColour } from "../safeguards"
import { connectionHex, soloTheme, type ShellTheme } from "../shell/theme"
import {
  ActionButton,
  Field,
  IconButton,
  LabelChip,
  Notice,
  ONE_LINE,
  SectionHeading,
  TextField,
} from "../ui/controls"
import { Icon } from "../ui/Icon"
import {
  connectionFromDatabaseFile,
  createDatabaseFile,
  openDatabaseFilesDialog,
  testConnection,
  type ConnectionTestResult,
} from "./connection-test"
import {
  buildConnectionFormModel,
  validateConnectionForm,
  type ConnectionFormField,
  type ConnectionFormTab,
} from "./form"
import {
  SSH_SECRET_FIELDS,
  type ConnectionStore,
  type SavedConnection,
} from "./store"

export interface ConnectionManagerActions {
  newConnection: () => void
  newDatabaseFile: () => void
  openDatabaseFiles: () => void
}

export interface ConnectionManagerProps {
  theme: Accessor<ShellTheme>
  /** The connection of the active query tab. */
  activeConnectionId?: string
  drivers: readonly Driver[]
  store: ConnectionStore
  connections: readonly SavedConnection[]
  onConnectionsChange: (connections: SavedConnection[]) => void
  onConnect?: (connection: SavedConnection) => void
  /** Receives the actions that menu commands share with this panel's buttons. */
  onReady?: (actions: ConnectionManagerActions) => void
  /** Factory creating a Worker for the given driver id (used by Test through DriverConnection). */
  createWorkerForDriver?: (driverId: string) => WorkerLike | undefined
  /** Optional override for SSH tunnel creation (defaults to `createSystemSshTunnel`). */
  createSshTunnel?: SshTunnelFactory
}

export function ConnectionManager(props: ConnectionManagerProps) {
  const defaultDriver = props.drivers[0]
  const theme = props.theme
  const [formOpen, setFormOpen] = createSignal(false)
  const [newFileOpen, setNewFileOpen] = createSignal(false)
  const [creatingFile, setCreatingFile] = createSignal(false)
  const [testing, setTesting] = createSignal(false)
  const [selectedDriverId, setSelectedDriverId] = createSignal(defaultDriver?.id ?? "")
  const [activeTab, setActiveTab] = createSignal<ConnectionFormTab>("General")
  const [editingId, setEditingId] = createSignal<string | null>(null)
  const [name, setName] = createSignal("")
  const [config, setConfig] = createSignal<Record<string, string>>(
    defaultDriver ? buildConnectionFormModel(defaultDriver).initialConfig : {},
  )
  const [secrets, setSecrets] = createSignal<Record<string, string>>({})
  /** Names of secret fields currently stored in the vault for the edited connection (values are never prefilled). */
  const [storedSecretFields, setStoredSecretFields] = createSignal<ReadonlySet<string>>(new Set())
  const [sshEnabled, setSshEnabled] = createSignal(false)
  const [sshHost, setSshHost] = createSignal("")
  const [sshPort, setSshPort] = createSignal("22")
  const [sshUser, setSshUser] = createSignal("")
  const [sshIdentityFile, setSshIdentityFile] = createSignal("")
  const [colour, setColour] = createSignal<ConnectionColour | undefined>(undefined)
  const [label, setLabel] = createSignal("")
  const [readOnly, setReadOnly] = createSignal(false)
  const [confirmWrites, setConfirmWrites] = createSignal(false)
  const [testResult, setTestResult] = createSignal<ConnectionTestResult | null>(null)
  const [errors, setErrors] = createSignal<string[]>([])

  const currentDriver = () =>
    props.drivers.find((d) => d.id === selectedDriverId()) ?? props.drivers[0]

  const formModel = () => {
    const driver = currentDriver()
    return driver ? buildConnectionFormModel(driver) : null
  }

  function resetFormForDriver(driverId: string) {
    const drv = props.drivers.find((d) => d.id === driverId) ?? props.drivers[0]
    setEditingId(null)
    setSelectedDriverId(drv?.id ?? "")
    setName("")
    setConfig(drv ? buildConnectionFormModel(drv).initialConfig : {})
    setSecrets({})
    setStoredSecretFields(new Set())
    setSshEnabled(false)
    setSshHost("")
    setSshPort("22")
    setSshUser("")
    setSshIdentityFile("")
    setColour(undefined)
    setLabel("")
    setReadOnly(false)
    setConfirmWrites(false)
    setActiveTab("General")
    setTestResult(null)
    setErrors([])
  }

  function openNewConnection() {
    resetFormForDriver(selectedDriverId())
    setFormOpen(true)
  }

  async function handleEditConnection(conn: SavedConnection) {
    setFormOpen(true)
    const drv = props.drivers.find((d) => d.id === conn.driverId)
    setEditingId(conn.id)
    setSelectedDriverId(conn.driverId)
    setName(conn.name)
    setConfig(drv ? buildConnectionFormModel(drv, conn).initialConfig : { ...conn.config })
    setSshEnabled(Boolean(conn.ssh?.enabled))
    setSshHost(conn.ssh?.host ?? "")
    setSshPort(conn.ssh?.port ? String(conn.ssh.port) : "22")
    setSshUser(conn.ssh?.user ?? "")
    setSshIdentityFile(conn.ssh?.identityFile ?? "")
    setColour(conn.colour ?? undefined)
    setLabel(conn.label ?? "")
    setReadOnly(conn.readOnly)
    setConfirmWrites(conn.confirmWrites)
    setActiveTab("General")
    setTestResult(null)
    setErrors([])
    // Never prefill stored secrets into plain-text <input> fields; only track which fields have a stored value.
    setSecrets({})
    setStoredSecretFields(new Set())

    try {
      const secretFields = [...(drv?.secretFields ?? []), ...SSH_SECRET_FIELDS]
      const loaded = await props.store.loadSecrets(conn.id, secretFields)
      setStoredSecretFields(new Set(Object.keys(loaded)))
    } catch (error) {
      setErrors([error instanceof Error ? error.message : String(error)])
    }
  }

  function clearSecretField(fieldName: string) {
    setSecrets((prev) => ({ ...prev, [fieldName]: "" }))
    setStoredSecretFields((prev) => {
      const next = new Set(prev)
      next.delete(fieldName)
      return next
    })
  }

  function mergeSecretsForTest(
    stored: Record<string, string>,
    edited: Record<string, string>,
  ): Record<string, string> {
    const merged: Record<string, string> = { ...stored }
    for (const [k, v] of Object.entries(edited)) {
      if (v === "") delete merged[k]
      else merged[k] = v
    }
    return merged
  }

  async function handleOpenDatabaseFiles() {
    setErrors([])
    try {
      const drafts = await openDatabaseFilesDialog()
      if (drafts.length === 0) return
      for (const draft of drafts) {
        await props.store.saveConnection(draft)
      }
      props.onConnectionsChange(await props.store.load())
    } catch (error) {
      setErrors([error instanceof Error ? error.message : String(error)])
    }
  }

  function openNewDatabaseFile() {
    setErrors([])
    setNewFileOpen(true)
  }

  async function handleCreateDatabaseFile(driver: Driver) {
    setErrors([])
    setCreatingFile(true)
    try {
      const created = await createDatabaseFile(driver)
      if (!created) return
      await props.store.saveConnection(created)
      props.onConnectionsChange(await props.store.load())
      setNewFileOpen(false)
      props.onConnect?.(created)
    } catch (error) {
      // A DriverError is a plain object with a message.
      setErrors([(error as { message?: string }).message ?? String(error)])
    } finally {
      setCreatingFile(false)
    }
  }

  async function handleFileDrop(paths: string[]) {
    setErrors([])
    try {
      let added = false
      for (const filePath of paths) {
        const draft = connectionFromDatabaseFile(filePath)
        if (draft) {
          await props.store.saveConnection(draft)
          added = true
        }
      }
      if (added) {
        props.onConnectionsChange(await props.store.load())
      }
    } catch (error) {
      setErrors([error instanceof Error ? error.message : String(error)])
    }
  }

  async function handleBrowseFieldFile(fieldName: string) {
    try {
      const picked = await selectFiles({ multiple: false, prompt: "Select File" })
      if (picked && picked[0]) {
        setConfig((prev) => ({ ...prev, [fieldName]: picked[0]! }))
      }
    } catch (error) {
      setErrors([error instanceof Error ? error.message : String(error)])
    }
  }

  function currentSshConfig(driver: Driver) {
    if (!driver.network || !sshEnabled()) return undefined
    const parsedPort = Number(sshPort())
    return {
      enabled: true,
      host: sshHost().trim(),
      ...(Number.isFinite(parsedPort) && parsedPort > 0 ? { port: Math.floor(parsedPort) } : {}),
      ...(sshUser().trim() ? { user: sshUser().trim() } : {}),
      ...(sshIdentityFile().trim() ? { identityFile: sshIdentityFile().trim() } : {}),
    }
  }

  async function handleTest() {
    const driver = currentDriver()
    if (!driver) return
    setTestResult(null)
    let effectiveSecrets = secrets()
    const currentId = editingId()
    if (currentId) {
      try {
        const secretFields = [...(driver.secretFields ?? []), ...SSH_SECRET_FIELDS]
        const stored = await props.store.loadSecrets(currentId, secretFields)
        effectiveSecrets = mergeSecretsForTest(stored, secrets())
      } catch (error) {
        setErrors([error instanceof Error ? error.message : String(error)])
        return
      }
    }
    const workerFactory = props.createWorkerForDriver
    setTesting(true)
    const result = await testConnection({
      driver,
      config: config(),
      secrets: effectiveSecrets,
      ssh: currentSshConfig(driver),
      createWorker: workerFactory
        ? () => {
            const w = workerFactory(driver.id)
            if (!w) throw new Error(`No worker configured for driver "${driver.id}"`)
            return w
          }
        : undefined,
      createSshTunnel: props.createSshTunnel,
    })
    setTesting(false)
    setTestResult(result)
  }

  async function handleSave() {
    const driver = currentDriver()
    if (!driver) return
    const validationErrors = validateConnectionForm(driver, {
      name: name(),
      config: config(),
      sshEnabled: sshEnabled(),
      sshHost: sshHost(),
    })
    setErrors(validationErrors)
    if (validationErrors.length > 0) return

    const ssh = currentSshConfig(driver)
    const saved: SavedConnection = {
      id: editingId() ?? crypto.randomUUID(),
      name: name().trim(),
      driverId: driver.id,
      config: config(),
      ...(ssh ? { ssh } : {}),
      ...(colour() ? { colour: colour() } : {}),
      ...(label().trim() ? { label: label().trim() } : {}),
      readOnly: readOnly(),
      confirmWrites: confirmWrites(),
    }

    try {
      await props.store.saveConnection(saved, secrets(), driver.secretFields ?? [])
      props.onConnectionsChange(await props.store.load())
      setFormOpen(false)
    } catch (error) {
      setErrors([error instanceof Error ? error.message : String(error)])
    }
  }

  async function handleDelete(id: string) {
    const conn = props.connections.find((c) => c.id === id)
    const drv = props.drivers.find((d) => d.id === conn?.driverId)
    try {
      await props.store.deleteConnection(id, drv?.secretFields ?? [])
      props.onConnectionsChange(await props.store.load())
      setFormOpen(false)
    } catch (error) {
      setErrors([error instanceof Error ? error.message : String(error)])
    }
  }

  props.onReady?.({
    newConnection: openNewConnection,
    newDatabaseFile: openNewDatabaseFile,
    openDatabaseFiles: () => void handleOpenDatabaseFiles(),
  })

  const formatTestResult = (res: ConnectionTestResult): string => {
    if (res.ok) return `Connected (${Math.round(res.durationMs)} ms)`
    return res.step ? `Failed at ${res.step}: ${res.message}` : `Failed: ${res.message}`
  }

  /** A blank input keeps a stored secret; only Clear removes it. */
  function changeSecret(fieldName: string, value: string) {
    setSecrets((prev) => {
      if (value === "" && storedSecretFields().has(fieldName)) {
        const next = { ...prev }
        delete next[fieldName]
        return next
      }
      return { ...prev, [fieldName]: value }
    })
  }

  const secretInput = (fieldName: string, testId: string, placeholder: string) => (
    <View style={{ display: "flex", flexDirection: "row", gap: 6 }}>
      <TextField
        theme={theme}
        testId={testId}
        value={secrets()[fieldName] ?? ""}
        placeholder={
          storedSecretFields().has(fieldName) ? "Saved (leave blank to keep)" : placeholder
        }
        onChange={(value) => changeSecret(fieldName, value)}
      />
      <Show when={storedSecretFields().has(fieldName)}>
        <ActionButton
          theme={theme}
          testId={`clear-secret-${fieldName}`}
          label="Clear"
          onClick={() => clearSecretField(fieldName)}
        />
      </Show>
    </View>
  )

  const generalField = (field: ConnectionFormField) => {
    const setValue = (value: string) => setConfig((prev) => ({ ...prev, [field.name]: value }))
    if (field.kind === "boolean") {
      return (
        <Switch
          testId={`field-switch-${field.name}`}
          checked={(config()[field.name] ?? field.defaultValue) === "true"}
          onChange={(checked) => setValue(checked ? "true" : "false")}
          label={field.label}
          theme={soloTheme(theme())}
        />
      )
    }
    return (
      <Field theme={theme} label={field.label} required={field.required}>
        <Show
          when={field.kind === "select" && field.options}
          fallback={
            <Show
              when={!field.isSecret}
              fallback={secretInput(
                field.name,
                `field-input-${field.name}`,
                field.placeholder ?? field.defaultValue ?? "",
              )}
            >
              <View style={{ display: "flex", flexDirection: "row", gap: 6 }}>
                <TextField
                  theme={theme}
                  testId={`field-input-${field.name}`}
                  value={config()[field.name] ?? ""}
                  placeholder={field.placeholder ?? field.defaultValue ?? ""}
                  onChange={setValue}
                />
                <Show when={field.kind === "file"}>
                  <ActionButton
                    theme={theme}
                    testId={`field-browse-${field.name}`}
                    label="Browse…"
                    onClick={() => void handleBrowseFieldFile(field.name)}
                  />
                </Show>
              </View>
            </Show>
          }
        >
          <Select
            testId={`field-select-${field.name}`}
            options={(field.options ?? []).map((opt) => ({ value: opt, label: opt }))}
            value={config()[field.name] ?? field.defaultValue}
            onChange={setValue}
            theme={soloTheme(theme())}
          />
        </Show>
      </Field>
    )
  }

  const colourSwatch = (value: ConnectionColour | undefined) => (
    <Button
      testId={`colour-${value ?? "none"}`}
      tabIndex={0}
      onClick={() => setColour(value)}
      style={{
        width: 26,
        height: 26,
        paddingLeft: 0,
        paddingRight: 0,
        paddingTop: 0,
        paddingBottom: 0,
        borderRadius: 13,
        borderWidth: 2,
        borderColor: colour() === value ? theme().text : "transparent",
        backgroundColor: "transparent",
        focusVisible: { borderColor: theme().accentText },
      }}
    >
      <Show
        when={value}
        fallback={<Icon name="close" colour={theme().textMuted} />}
      >
        <View
          style={{
            width: 16,
            height: 16,
            borderRadius: 8,
            backgroundColor: connectionHex(value) ?? theme().selectedBg,
          }}
        />
      </Show>
    </Button>
  )

  const connectionForm = () => (
    <View testId="connection-form" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <View style={{ display: "flex", flexDirection: "row", alignItems: "flex-end", gap: 10 }}>
        <View style={{ flexGrow: 1, width: 0 }}>
          <Field theme={theme} label="Name" required>
            <TextField
              theme={theme}
              testId="connection-name-input"
              value={name()}
              placeholder="My database"
              onChange={setName}
            />
          </Field>
        </View>
        <Select
          testId="driver-select"
          theme={soloTheme(theme())}
          style={{ height: 30, width: 150, borderColor: theme().inputBorder }}
          options={props.drivers.map((d) => ({ value: d.id, label: d.displayName }))}
          value={selectedDriverId()}
          onChange={(id) => {
            const drv = props.drivers.find((d) => d.id === id)
            setSelectedDriverId(id)
            if (drv && !editingId()) {
              setConfig(buildConnectionFormModel(drv).initialConfig)
            }
            setActiveTab("General")
            setTestResult(null)
          }}
        />
      </View>

      <View
        style={{
          display: "flex",
          flexDirection: "row",
          gap: 18,
          borderBottomWidth: 1,
          borderColor: theme().border,
        }}
      >
        <For each={formModel()?.tabs ?? []}>
          {(tab) => (
            <Button
              testId={`form-tab-${tab}`}
              tabIndex={0}
              onClick={() => setActiveTab(tab)}
              style={{
                paddingLeft: 1,
                paddingRight: 1,
                paddingTop: 4,
                paddingBottom: 7,
                borderRadius: 0,
                borderBottomWidth: 2,
                borderColor: activeTab() === tab ? theme().accent : "transparent",
                backgroundColor: "transparent",
                focusVisible: { borderColor: theme().accentText },
              }}
            >
              <Text
                style={{
                  fontSize: 13,
                  fontWeight: 500,
                  color: activeTab() === tab ? theme().text : theme().textMuted,
                }}
              >
                {tab}
              </Text>
            </Button>
          )}
        </For>
      </View>

      <View
        style={{
          display: "flex",
          flexDirection: "column",
          gap: 12,
          minHeight: 236,
          maxHeight: 360,
          overflowY: "scroll",
        }}
      >
        <Show when={activeTab() === "General"}>
          <For each={formModel()?.fields ?? []}>{(field) => generalField(field)}</For>
        </Show>

        <Show when={activeTab() === "SSH" && formModel()?.supportsSsh}>
          <View testId="ssh-tab-panel" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <Switch
              testId="ssh-enabled-switch"
              checked={sshEnabled()}
              onChange={setSshEnabled}
              label="Connect through an SSH tunnel"
              theme={soloTheme(theme())}
            />
            <Field theme={theme} label="SSH host">
              <TextField
                theme={theme}
                testId="ssh-host-input"
                value={sshHost()}
                placeholder="bastion.example.com"
                onChange={setSshHost}
              />
            </Field>
            <Field theme={theme} label="SSH port">
              <TextField
                theme={theme}
                testId="ssh-port-input"
                value={sshPort()}
                placeholder="22"
                onChange={setSshPort}
              />
            </Field>
            <Field theme={theme} label="SSH user">
              <TextField
                theme={theme}
                testId="ssh-user-input"
                value={sshUser()}
                placeholder="ubuntu"
                onChange={setSshUser}
              />
            </Field>
            <Field theme={theme} label="Identity file">
              <TextField
                theme={theme}
                testId="ssh-identity-input"
                value={sshIdentityFile()}
                placeholder="~/.ssh/id_ed25519"
                onChange={setSshIdentityFile}
              />
            </Field>
            <Field theme={theme} label="SSH password">
              {secretInput("sshPassword", "ssh-password-input", "Optional password")}
            </Field>
            <Field theme={theme} label="Key passphrase">
              {secretInput("sshPassphrase", "ssh-passphrase-input", "Optional key passphrase")}
            </Field>
          </View>
        </Show>

        <Show when={activeTab() === "Options"}>
          <View
            testId="options-tab-panel"
            style={{ display: "flex", flexDirection: "column", gap: 14 }}
          >
            <Field theme={theme} label="Colour">
              <View
                testId="colour-select"
                style={{ display: "flex", flexDirection: "row", gap: 4 }}
              >
                {colourSwatch(undefined)}
                <For each={CONNECTION_COLOURS}>{(value) => colourSwatch(value)}</For>
              </View>
            </Field>
            <Field theme={theme} label="Label">
              <TextField
                theme={theme}
                testId="label-input"
                value={label()}
                placeholder="PROD"
                onChange={setLabel}
              />
            </Field>
            <Switch
              testId="readonly-switch"
              checked={readOnly()}
              onChange={setReadOnly}
              label="Read-only connection"
              theme={soloTheme(theme())}
            />
            <Switch
              testId="confirm-writes-switch"
              checked={confirmWrites()}
              onChange={setConfirmWrites}
              label="Confirm before running writes"
              theme={soloTheme(theme())}
            />
          </View>
        </Show>
      </View>

      <Show when={errors().length > 0}>
        <Notice theme={theme} testId="form-errors" text={errors().join("; ")} />
      </Show>
      <Show when={testResult()}>
        <Text
          testId="test-connection-result"
          style={{ fontSize: 12, color: testResult()!.ok ? theme().success : theme().danger }}
        >
          {formatTestResult(testResult()!)}
        </Text>
      </Show>

      <View style={{ display: "flex", flexDirection: "row", gap: 8 }}>
        <ActionButton
          theme={theme}
          testId="test-connection-button"
          label={testing() ? "Testing…" : "Test connection"}
          disabled={testing()}
          onClick={() => void handleTest()}
        />
        <Show when={editingId()}>
          <ActionButton
            theme={theme}
            testId="delete-connection-button"
            label="Delete"
            kind="danger"
            onClick={() => void handleDelete(editingId()!)}
          />
        </Show>
        <View style={{ flexGrow: 1 }} />
        <ActionButton theme={theme} label="Cancel" onClick={() => setFormOpen(false)} />
        <ActionButton
          theme={theme}
          testId="save-connection-button"
          label="Save"
          kind="primary"
          onClick={() => void handleSave()}
        />
      </View>
    </View>
  )

  return (
    <View
      testId="connection-manager"
      {...({
        onFileDrop: (event: { paths?: string[] }) => {
          if (Array.isArray(event.paths)) {
            void handleFileDrop(event.paths)
          }
        },
      } as Record<string, unknown>)}
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 1,
        borderRadius: 6,
        fileDragOver: { backgroundColor: theme().hoverBg },
      }}
    >
      <SectionHeading theme={theme} title="Connections">
        <IconButton
          theme={theme}
          testId="new-db-file-button"
          icon="newDatabase"
          label="New database file"
          onClick={openNewDatabaseFile}
        />
        <IconButton
          theme={theme}
          testId="open-db-file-button"
          icon="folder"
          label="Open a database file"
          onClick={() => void handleOpenDatabaseFiles()}
        />
        <IconButton
          theme={theme}
          testId="new-connection-button"
          icon="plus"
          label="New connection"
          onClick={openNewConnection}
        />
      </SectionHeading>

      <For
        each={props.connections}
        fallback={
          <Text
            style={{
              fontSize: 12,
              lineHeight: 17,
              color: theme().textMuted,
              paddingLeft: 8,
              paddingRight: 8,
              paddingBottom: 6,
            }}
          >
            Saved connections appear here. You can also drop a database file on this list.
          </Text>
        }
      >
        {(conn) => (
          <View
            testId={`connection-item-${conn.id}`}
            style={{
              display: "flex",
              flexDirection: "row",
              alignItems: "center",
              height: 42,
              flexShrink: 0,
              paddingRight: 6,
              borderRadius: 6,
              backgroundColor:
                props.activeConnectionId === conn.id ? theme().selectedBg : "transparent",
              hover: {
                backgroundColor:
                  props.activeConnectionId === conn.id ? theme().selectedBg : theme().hoverBg,
              },
            }}
          >
            <Button
              testId={`connect-connection-${conn.id}`}
              tabIndex={0}
              onClick={() => props.onConnect?.(conn)}
              style={{
                flexGrow: 1,
                width: 0,
                minWidth: 0,
                height: 42,
                justifyContent: "flex-start",
                gap: 9,
                paddingLeft: 7,
                paddingRight: 6,
                paddingTop: 0,
                paddingBottom: 0,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: "transparent",
                backgroundColor: "transparent",
                focusVisible: { borderColor: theme().accentText },
              }}
            >
              <View
                style={{
                  width: 4,
                  height: 26,
                  flexShrink: 0,
                  borderRadius: 2,
                  backgroundColor: connectionHex(conn.colour) ?? theme().inputBorder,
                }}
              />
              <View
                style={{
                  flexGrow: 1,
                  width: 0,
                  minWidth: 0,
                  display: "flex",
                  flexDirection: "column",
                  gap: 1,
                }}
              >
                <Text style={{ ...ONE_LINE, fontSize: 13, lineHeight: 17, color: theme().text }}>
                  {conn.name}
                </Text>
                <Text
                  style={{ ...ONE_LINE, fontSize: 11, lineHeight: 14, color: theme().textMuted }}
                >
                  {`${props.drivers.find((d) => d.id === conn.driverId)?.displayName ?? conn.driverId}${
                    conn.readOnly ? ", read-only" : ""
                  }`}
                </Text>
              </View>
              <Show when={conn.label}>
                <LabelChip theme={theme} label={conn.label!} colour={connectionHex(conn.colour)} />
              </Show>
            </Button>
            <IconButton
              theme={theme}
              testId={`edit-connection-${conn.id}`}
              icon="pencil"
              label="Edit connection"
              onClick={() => void handleEditConnection(conn)}
            />
          </View>
        )}
      </For>

      <Show when={errors().length > 0 && !formOpen() && !newFileOpen()}>
        <Notice theme={theme} testId="connections-error" text={errors().join("; ")} />
      </Show>

      <Dialog
        testId="connection-dialog"
        open={formOpen()}
        onOpenChange={setFormOpen}
        title={editingId() ? "Edit connection" : "New connection"}
        theme={soloTheme(theme())}
        style={{ width: 500, backgroundColor: theme().raisedBg }}
      >
        <Show when={formOpen()}>{connectionForm()}</Show>
      </Dialog>

      <Dialog
        testId="new-database-dialog"
        open={newFileOpen()}
        onOpenChange={setNewFileOpen}
        title="New database file"
        theme={soloTheme(theme())}
        style={{ width: 400, backgroundColor: theme().raisedBg }}
      >
        <Show when={newFileOpen()}>
          <View style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <Text style={{ fontSize: 12, lineHeight: 17, color: theme().textMuted }}>
              Choose the type of database, then where to save the file.
            </Text>
            <Show when={errors().length > 0}>
              <Notice theme={theme} testId="new-database-error" text={errors().join("; ")} />
            </Show>
            <View style={{ display: "flex", flexDirection: "row", gap: 8 }}>
              <For each={props.drivers.filter((driver) => driver.createDatabase)}>
                {(driver) => (
                  <ActionButton
                    theme={theme}
                    testId={`create-database-${driver.id}`}
                    label={`${driver.displayName}…`}
                    disabled={creatingFile()}
                    onClick={() => void handleCreateDatabaseFile(driver)}
                  />
                )}
              </For>
              <View style={{ flexGrow: 1 }} />
              <ActionButton theme={theme} label="Cancel" onClick={() => setNewFileOpen(false)} />
            </View>
          </View>
        </Show>
      </Dialog>
    </View>
  )
}
