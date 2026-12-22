import {
  cellToJsonValue,
  escapeCsvField,
  formatCsvCell,
  type CellValue,
  type Column,
  type Row,
} from "@rowhound/driver-api"
import type { CellRange } from "@solo/solid"

const MIN_COLUMN_WIDTH = 60
const MAX_COLUMN_WIDTH = 400
/** Space the grid leaves around a cell's text. */
const CELL_PADDING = 16
/** Longer text is wider than the widest column anyway. */
const MEASURED_CHARS = 200

/** A cell's text in the grid. NULL stays `null`, which the grid paints as NULL. */
export function displayCell(cell: CellValue): string | null {
  if (cell.kind === "null") return null
  if (cell.kind === "json") return JSON.stringify(cell.value)
  return String(cellToJsonValue(cell))
}

/** A cell's text in the viewer: as in the grid, but with JSON indented. */
export function viewCell(cell: CellValue): string {
  return cell.kind === "json" ? JSON.stringify(cell.value, null, 2) : (displayCell(cell) ?? "NULL")
}

/** CSV of the selected cells that are loaded: a header and rows for each range. */
export function rowsAsCsv(
  columns: readonly Column[],
  rows: readonly Row[],
  ranges: readonly CellRange[],
): string {
  return ranges
    .map(({ anchor, head }) => {
      const firstColumn = Math.min(anchor.column, head.column)
      const endColumn = Math.max(anchor.column, head.column) + 1
      const header = columns.slice(firstColumn, endColumn).map((column) => escapeCsvField(column.name))
      const body = rows
        .slice(Math.min(anchor.row, head.row), Math.max(anchor.row, head.row) + 1)
        .map((row) => row.slice(firstColumn, endColumn).map(formatCsvCell).join(","))
      return [header.join(","), ...body].join("\n")
    })
    .join("\n\n")
}

export function columnWidths(
  titles: readonly string[],
  firstPage: readonly (readonly (string | null)[])[],
  measure: (texts: readonly string[]) => number[],
): number[] {
  const texts = [titles, ...firstPage].flatMap((row) =>
    titles.map((_, column) => (row[column] ?? "NULL").slice(0, MEASURED_CHARS)),
  )
  const measured = measure(texts)
  return titles.map((_, column) => {
    let width = 0
    for (let i = column; i < measured.length; i += titles.length) width = Math.max(width, measured[i]!)
    return Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, Math.ceil(width) + CELL_PADDING))
  })
}
