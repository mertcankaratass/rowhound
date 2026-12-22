import type { Accessor } from "solid-js"
import { View, type EventPayload } from "@solo/solid"
import type { ShellTheme } from "../shell/theme"

/** A line between two panes. Dragging it reports the pointer's window position on its axis. */
export function Splitter(props: {
  theme: Accessor<ShellTheme>
  /** The way the panes sit: "row" is side by side. */
  direction: "row" | "column"
  onDrag: (position: number) => void
  testId?: string
}) {
  const row = props.direction === "row"
  let dragging = false
  return (
    <View
      testId={props.testId}
      pointerCapture
      onMouseDown={(event) => {
        dragging = event.button === 0
      }}
      onMouseUp={() => {
        dragging = false
      }}
      {...({
        onMouseMove: (event: EventPayload) => {
          // A move without the left button down ends a drag released elsewhere.
          if (event.pressedButton !== 0) dragging = false
          if (!dragging) return
          const position = row ? event.x : event.y
          if (position !== undefined) props.onDrag(position)
        },
      } as Record<string, unknown>)}
      style={{
        flexShrink: 0,
        ...(row ? { width: 5 } : { height: 5 }),
        cursor: row ? "col-resize" : "row-resize",
        ...(row ? { borderRightWidth: 1 } : { borderTopWidth: 1 }),
        borderColor: props.theme().border,
        backgroundColor: row ? props.theme().sidebarBg : props.theme().bg,
        hover: { borderColor: props.theme().accentText },
      }}
    />
  )
}
