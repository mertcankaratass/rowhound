import { createSignal, Show, type Accessor } from "solid-js"
import { Button, Dialog, Text, View } from "@solo/solid"
import type { ShellTheme } from "../shell/theme"
import { parseLimit, type Settings } from "./settings"

export interface SettingsDialogProps {
  open: boolean
  settings: Settings
  /** Throws when the settings cannot be saved; the dialog then shows why and stays open. */
  onSave: (settings: Settings) => void
  onClose: () => void
  theme: Accessor<ShellTheme>
}

const BUTTON_STYLE = { paddingLeft: 10, paddingRight: 10, paddingTop: 5, paddingBottom: 5 }

function SettingsForm(props: Omit<SettingsDialogProps, "open">) {
  const [rows, setRows] = createSignal(String(props.settings.maxResultRows))
  const [megabytes, setMegabytes] = createSignal(String(props.settings.maxResultMegabytes))
  const [error, setError] = createSignal<string | null>(null)

  function save() {
    const maxResultRows = parseLimit(rows())
    const maxResultMegabytes = parseLimit(megabytes())
    if (maxResultRows === null || maxResultMegabytes === null) {
      setError("Each limit must be a whole number of at least 1")
      return
    }
    try {
      props.onSave({ maxResultRows, maxResultMegabytes })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
      return
    }
    props.onClose()
  }

  const field = (
    label: string,
    testId: string,
    value: Accessor<string>,
    onChange: (value: string) => void,
  ) => (
    <View style={{ display: "flex", flexDirection: "column", gap: 2 }}>
      <Text style={{ fontSize: 11, color: props.theme().text }}>{label}</Text>
      <input
        testId={testId}
        value={value()}
        onChange={(event) => onChange(event.value ?? "")}
        theme={{ appearance: props.theme().appearance }}
        style={{
          height: 26,
          paddingLeft: 6,
          paddingRight: 6,
          borderWidth: 1,
          borderRadius: 4,
          borderColor: props.theme().border,
          fontSize: 12,
          color: props.theme().text,
        }}
      />
    </View>
  )

  return (
    <View style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {field("Most rows to load per result", "settings-max-rows", rows, setRows)}
      {field("Most data to load per result (MB)", "settings-max-megabytes", megabytes, setMegabytes)}
      <Text style={{ fontSize: 11, color: props.theme().textMuted }}>
        Loading stops at the first limit reached. Higher limits use more memory. Changes apply to
        the next query.
      </Text>
      <Show when={error()}>
        <Text testId="settings-error" style={{ fontSize: 11, color: "#ef4444" }}>
          {error()}
        </Text>
      </Show>
      <View style={{ display: "flex", flexDirection: "row", justifyContent: "flex-end", gap: 6 }}>
        <Button testId="settings-cancel" onClick={() => props.onClose()} style={BUTTON_STYLE}>
          <Text style={{ fontSize: 11, color: props.theme().text }}>Cancel</Text>
        </Button>
        <Button testId="settings-save" onClick={save} style={BUTTON_STYLE}>
          <Text style={{ fontSize: 11, color: props.theme().text }}>Save</Text>
        </Button>
      </View>
    </View>
  )
}

export function SettingsDialog(props: SettingsDialogProps) {
  return (
    <Dialog
      testId="settings-dialog"
      open={props.open}
      onOpenChange={(open) => {
        if (!open) props.onClose()
      }}
      title="Settings"
      style={{ width: 380 }}
    >
      {/* Mounted per opening, so the fields start from the current settings. */}
      <Show when={props.open}>
        <SettingsForm
          settings={props.settings}
          onSave={props.onSave}
          onClose={props.onClose}
          theme={props.theme}
        />
      </Show>
    </Dialog>
  )
}
