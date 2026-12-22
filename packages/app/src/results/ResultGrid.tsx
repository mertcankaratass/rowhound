import { createSignal, Show, type Accessor } from "solid-js"
import type { CellValue } from "@rowhound/driver-api"
import {
  Button,
  createContextMenu,
  DataGrid,
  Dialog,
  measureText,
  Text,
  View,
  writeClipboardText,
  type DataGridCellEvent,
  type DataGridColumn,
  type DataGridController,
} from "@solo/solid"
import { MONO_FONT, soloTheme, type ShellTheme } from "../shell/theme"
import { ONE_LINE } from "../ui/controls"
import { columnWidths, displayCell, rowsAsCsv, viewCell } from "./cells"
import type { ResultLimits, ResultSet, ResultView } from "./result-set"

const FONT_SIZE = 12

export interface ResultGridProps {
  rows: ResultSet
  durationMs: number
  theme: Accessor<ShellTheme>
}

function gridColumns(rows: ResultSet): DataGridColumn[] {
  const titles = rows.columns.map((column) => column.name)
  const widths = columnWidths(titles, rows.firstPage(), (texts) =>
    measureText(texts, { fontSize: FONT_SIZE }),
  )
  return titles.map((title, index) => {
    const kind = rows.rows.find((row) => row[index]?.kind !== "null")?.[index]?.kind
    return {
      // Two columns of a result can share a name, so the key is the position.
      key: String(index),
      title,
      width: widths[index],
      align: kind === "integer" || kind === "float" ? "end" : "start",
    }
  })
}

function describeRows({ rowCount, state, error }: ResultView, limits: ResultLimits): string {
  const count = `${rowCount.toLocaleString("en-US")} ${rowCount === 1 ? "row" : "rows"}`
  switch (state) {
    case "partial":
      return `${count} fetched, scroll down for more`
    case "complete":
      return count
    case "row-limit":
      return `First ${count}, the limit in Settings`
    case "size-limit":
      return `First ${count}, stopped at the ${limits.bytes / 1024 / 1024} MB limit in Settings`
    case "closed":
      return `${count} fetched, the result was closed before the rest`
    case "error":
      return `${count} fetched, then failed: ${error?.message}`
  }
}

export function ResultGrid(props: ResultGridProps) {
  const rows = props.rows
  const columns = gridColumns(rows)
  let grid: DataGridController | undefined
  const [frozen, setFrozen] = createSignal(false)
  const [viewed, setViewed] = createSignal<{ title: string; cell: CellValue } | null>(null)

  function openMenu(event: DataGridCellEvent) {
    const row = rows.rows[event.row]
    const cell = row?.[event.column]
    if (!cell) return
    const actions: Record<string, () => string | null> = {
      value: () => displayCell(cell) ?? "",
      json: () => rows.rowAsJson(event.row),
      csv: () => rowsAsCsv(rows.columns, rows.rows, grid?.getSelection() ?? []),
    }
    const menu = createContextMenu(
      [
        { id: "value", label: "Copy value" },
        { id: "json", label: "Copy row as JSON" },
        { id: "csv", label: "Copy selection as CSV" },
      ],
      (id) => {
        const text = actions[id]?.()
        if (text != null) writeClipboardText(text)
      },
    )
    void menu
      .show(event)
      .catch((error) => console.error("Failed to open result context menu:", error))
      .finally(() => menu.dispose())
  }

  return (
    <View
      style={{
        display: "flex",
        flexDirection: "column",
        flexGrow: 1,
        height: 0,
        minHeight: 0,
      }}
    >
      <DataGrid
        testId="result-grid"
        ref={(controller) => {
          grid = controller
          rows.attachGrid(controller)
        }}
        columns={columns}
        // While more rows may come, one empty row below the loaded ones makes
        // the grid ask for the next page when the view gets near it.
        rowCount={rows.view().rowCount + (rows.view().state === "partial" ? 1 : 0)}
        frozenColumns={frozen() ? 1 : 0}
        onNeedRows={() => void rows.fetchPage()}
        onCellContextMenu={openMenu}
        onCellDoubleClick={(event) => {
          const cell = rows.rows[event.row]?.[event.column]
          if (cell) setViewed({ title: rows.columns[event.column]!.name, cell })
        }}
        theme={{ ...soloTheme(props.theme()), bg: props.theme().bg }}
        style={{ flexGrow: 1, height: 0, minHeight: 0, fontSize: FONT_SIZE }}
      />
      <View
        style={{
          display: "flex",
          flexDirection: "row",
          alignItems: "center",
          height: 30,
          flexShrink: 0,
          gap: 8,
          paddingLeft: 14,
          paddingRight: 8,
          borderTopWidth: 1,
          borderColor: props.theme().border,
        }}
      >
        <Text
          testId="result-summary"
          style={{
            ...ONE_LINE,
            flexGrow: 1,
            width: 0,
            fontSize: 12,
            color: rows.view().state === "error" ? props.theme().danger : props.theme().textMuted,
          }}
        >
          {`${describeRows(rows.view(), rows.limits)} · ${Math.round(props.durationMs)} ms`}
        </Text>
        <Button
          testId="freeze-first-column"
          onClick={() => setFrozen((value) => !value)}
          tabIndex={0}
          style={{
            height: 22,
            paddingLeft: 8,
            paddingRight: 8,
            paddingTop: 0,
            paddingBottom: 0,
            borderRadius: 4,
            borderWidth: 1,
            borderColor: "transparent",
            backgroundColor: frozen() ? props.theme().selectedBg : "transparent",
            hover: { backgroundColor: props.theme().hoverBg },
            focusVisible: { borderColor: props.theme().accentText },
          }}
        >
          <Text style={{ fontSize: 12, color: props.theme().textMuted }}>
            {frozen() ? "Unfreeze first column" : "Freeze first column"}
          </Text>
        </Button>
      </View>
      <Dialog
        testId="cell-viewer"
        open={viewed() !== null}
        onOpenChange={(open) => {
          if (!open) setViewed(null)
        }}
        title={viewed()?.title}
        theme={soloTheme(props.theme())}
        style={{ width: 640, backgroundColor: props.theme().raisedBg }}
      >
        <Show when={viewed()}>
          <textarea
            testId="cell-viewer-text"
            readOnly
            value={viewCell(viewed()!.cell)}
            theme={soloTheme(props.theme())}
            style={{
              height: 360,
              padding: 10,
              borderRadius: 6,
              backgroundColor: props.theme().bg,
              fontFamily: MONO_FONT,
              fontSize: 12,
              color: props.theme().text,
            }}
          />
        </Show>
      </Dialog>
    </View>
  )
}
