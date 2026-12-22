import { For, Match, Show, Switch, type Accessor } from "solid-js"
import { Button, Text, View, type StyleDesc } from "@solo/solid"
import { SqlEditor } from "../editor/SqlEditor"
import { ResultGrid } from "../results/ResultGrid"
import { SchemaBrowser } from "../schema/SchemaBrowser"
import type { ShellTheme } from "../shell/theme"
import type { OpenConnection } from "../connections/open-connection"
import type { QueryTab, StatementOutcome, StatementResult, Workspace } from "./workspace"

interface PaneProps {
  workspace: Workspace
  theme: Accessor<ShellTheme>
}

const ERROR_COLOUR = "#ef4444"

const SMALL_BUTTON: StyleDesc = {
  paddingLeft: 6,
  paddingRight: 6,
  paddingTop: 3,
  paddingBottom: 3,
  borderRadius: 4,
}

/**
 * Fills its pane, or takes no space. Solo has no `display: "none"`; a mounted
 * but empty box keeps an inactive tab's undo history and scroll position.
 */
function paneStyle(shown: boolean): StyleDesc {
  return {
    display: "flex",
    flexDirection: "column",
    flexGrow: shown ? 1 : 0,
    height: 0,
    minHeight: 0,
    overflow: "hidden",
  }
}

export function EditorPane(props: PaneProps) {
  const { workspace } = props
  const isActive = (tab: QueryTab) => workspace.activeTab() === tab
  return (
    <Show
      when={workspace.tabs().length > 0}
      fallback={
        <Text style={{ fontSize: 13, color: props.theme().textMuted }}>
          Click a connection to open it
        </Text>
      }
    >
      <View
        testId="query-tabs"
        style={{ display: "flex", flexDirection: "row", flexWrap: "wrap", gap: 4 }}
      >
        <For each={workspace.tabs()}>
          {(tab) => (
            <View
              style={{
                display: "flex",
                flexDirection: "row",
                alignItems: "center",
                borderRadius: 4,
                backgroundColor: isActive(tab) ? props.theme().hoverBg : "transparent",
              }}
            >
              <Button
                testId={`query-tab-${tab.id}`}
                onClick={() => workspace.activate(tab)}
                style={{ ...SMALL_BUTTON, backgroundColor: "transparent" }}
              >
                <Text
                  style={{
                    fontSize: 12,
                    color: isActive(tab) ? props.theme().text : props.theme().textMuted,
                  }}
                >
                  {`${tab.title} · ${tab.connection.saved.name}`}
                </Text>
              </Button>
              <Button
                testId={`close-tab-${tab.id}`}
                onClick={() => void workspace.closeTab(tab)}
                style={{ ...SMALL_BUTTON, backgroundColor: "transparent" }}
              >
                <Text style={{ fontSize: 12, color: props.theme().textMuted }}>×</Text>
              </Button>
            </View>
          )}
        </For>
        <Button
          testId="new-query-tab"
          onClick={() => void workspace.newTab()}
          style={{ ...SMALL_BUTTON, backgroundColor: "transparent" }}
        >
          <Text style={{ fontSize: 12, color: props.theme().textMuted }}>+</Text>
        </Button>
      </View>
      <For each={workspace.tabs()}>
        {(tab) => (
          <View style={paneStyle(isActive(tab))}>
            <SqlEditor tab={tab} theme={props.theme} />
          </View>
        )}
      </For>
    </Show>
  )
}

function firstLine(sql: string): string {
  const line = sql.trim().split("\n", 1)[0]!
  return line.length > 24 ? `${line.slice(0, 24)}…` : line
}

function Outcome(props: { result: StatementResult; theme: Accessor<ShellTheme> }) {
  const as = <K extends StatementOutcome["kind"]>(kind: K) => {
    const outcome = props.result.outcome()
    return outcome.kind === kind ? (outcome as Extract<StatementOutcome, { kind: K }>) : undefined
  }
  return (
    <Switch>
      <Match when={as("running")}>
        <Text testId="result-running" style={{ fontSize: 12, color: props.theme().textMuted }}>
          Running…
        </Text>
      </Match>
      <Match when={as("error")}>
        <Text testId="result-error" style={{ fontSize: 12, color: ERROR_COLOUR }}>
          {as("error")?.message}
        </Text>
      </Match>
      <Match when={as("command")}>
        <Text testId="result-command" style={{ fontSize: 12, color: props.theme().text }}>
          {`Done${
            as("command")?.rowsAffected == null ? "" : `, ${as("command")?.rowsAffected} rows affected`
          } · ${Math.round(as("command")?.durationMs ?? 0)} ms`}
        </Text>
      </Match>
      <Match when={as("rows")}>
        <ResultGrid
          rows={as("rows")!.rows}
          durationMs={as("rows")!.durationMs}
          theme={props.theme}
        />
      </Match>
    </Switch>
  )
}

export function ResultsPane(props: PaneProps) {
  const { workspace } = props
  return (
    <For each={workspace.tabs()}>
      {(tab) => (
        <View style={{ ...paneStyle(workspace.activeTab() === tab), gap: 6 }}>
          <Show when={tab.view().results.length > 1}>
            <View style={{ display: "flex", flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
              <For each={tab.view().results}>
                {(result, index) => (
                  <Button
                    testId={`result-tab-${index() + 1}`}
                    onClick={() => workspace.showResult(tab, result)}
                    style={{
                      ...SMALL_BUTTON,
                      backgroundColor:
                        tab.view().activeResult === result ? props.theme().hoverBg : "transparent",
                    }}
                  >
                    <Text style={{ fontSize: 11, color: props.theme().text }}>
                      {`${index() + 1}: ${firstLine(result.sql)}`}
                    </Text>
                  </Button>
                )}
              </For>
            </View>
          </Show>
          <For each={tab.view().results}>
            {(result) => (
              <View style={paneStyle(tab.view().activeResult === result)}>
                <Outcome result={result} theme={props.theme} />
              </View>
            )}
          </For>
        </View>
      )}
    </For>
  )
}

export function SchemaPane(props: PaneProps) {
  const connections = (): OpenConnection[] => {
    const tab = props.workspace.activeTab()
    return tab ? [tab.connection] : []
  }
  return (
    <>
      <Show when={props.workspace.connectError()}>
        <Text testId="connect-error" style={{ fontSize: 12, color: ERROR_COLOUR }}>
          {props.workspace.connectError()}
        </Text>
      </Show>
      <For
        each={connections()}
        fallback={
          <Text style={{ fontSize: 12, color: props.theme().textMuted }}>
            Click a connection to browse its schema
          </Text>
        }
      >
        {(connection) => (
          <SchemaBrowser
            controller={connection.schema}
            quoteIdentifier={connection.driver.dialect.quoteIdentifier}
            onSelectTop100={(sql) => void props.workspace.openQuery(sql)}
            textColor={props.theme().text}
            mutedColor={props.theme().textMuted}
            borderColor={props.theme().border}
          />
        )}
      </For>
    </>
  )
}

/** The active tab's connection and transaction, then the latest notice. */
export function StatusLine(props: PaneProps) {
  const { workspace } = props
  const session = () => workspace.activeTab()?.view().session

  const text = () => {
    const tab = workspace.activeTab()
    const parts: string[] = []
    if (tab) {
      const { saved } = tab.connection
      parts.push(`${saved.label ? `[${saved.label}] ` : ""}${saved.name}`)
      if (saved.readOnly) parts.push("read-only")
      const { state, transactionState, transactionLost, lastError } = tab.view().session
      if (state === "disconnected") {
        parts.push(`Disconnected: ${lastError?.message ?? "connection lost"}`)
        if (transactionLost) parts.push("its open transaction was lost")
      } else if (tab.view().running) {
        parts.push("Running…")
      }
      if (transactionState === "open") parts.push("transaction open")
      if (transactionState === "failed") parts.push("transaction failed, roll it back")
    }
    const notice = workspace.notice()
    if (notice) parts.push(notice)
    return parts.join(" · ") || "Ready"
  }

  return (
    <View
      style={{
        display: "flex",
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        flexGrow: 1,
        minWidth: 0,
      }}
    >
      <Text
        testId="status-text"
        style={{
          fontSize: 11,
          color: props.theme().textMuted,
          whiteSpace: "nowrap",
          textOverflow: "ellipsis",
          overflow: "hidden",
        }}
      >
        {text()}
      </Text>
      <Show when={session()?.state === "disconnected"}>
        <Button
          testId="reconnect-button"
          onClick={() => void workspace.reconnect(workspace.activeTab()!)}
          style={{ paddingLeft: 6, paddingRight: 6, borderRadius: 4 }}
        >
          <Text style={{ fontSize: 11, color: props.theme().text }}>Reconnect</Text>
        </Button>
      </Show>
    </View>
  )
}
