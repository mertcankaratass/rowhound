import { createSignal, onCleanup, Show, type Accessor } from "solid-js"
import type { SyntaxErrorSpan } from "@rowhound/sql-syntax"
import { Text, View, type EventPayload, type TextareaController } from "@solo/solid"
import { MONO_FONT, soloTheme, type ShellTheme } from "../shell/theme"
import type { QueryTab } from "../workspace/workspace"
import type { HighlightUpdate } from "./highlight"
import { findSyntaxError } from "./syntax-error"

/** How long typing must pause before the statement at the caret is checked. */
const SYNTAX_CHECK_DELAY_MS = 400

export interface SqlEditorProps {
  tab: QueryTab
  theme: Accessor<ShellTheme>
}

export function SqlEditor(props: SqlEditorProps) {
  const tab = props.tab
  const [error, setError] = createSignal<SyntaxErrorSpan | null>(null)
  let revision = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  function paint(update: HighlightUpdate | null) {
    if (update) tab.editor?.setHighlights(revision, update.highlights, { range: update.range })
  }

  function checkSyntax() {
    const caret = tab.editor?.getSelections().at(-1)?.head ?? 0
    const found = findSyntaxError(tab.highlighter.document, caret)
    paint(tab.highlighter.setError(found))
    setError(found)
  }

  function handleChange(event: EventPayload) {
    revision = event.revision ?? revision
    paint(tab.highlighter.edit(event.edits ?? []))
    setError(null)
    clearTimeout(timer)
    timer = setTimeout(checkSyntax, SYNTAX_CHECK_DELAY_MS)
  }

  /** Solo's textarea submits on Enter and moves the focus on Tab; a script needs both as text. */
  function handleKeyDown(event: EventPayload) {
    const text = event.key === "enter" ? "\n" : event.key === "tab" ? "  " : null
    const editor = tab.editor
    const selection = editor?.getSelections().at(-1)
    if (text === null || !editor || !selection) return
    const start = Math.min(selection.anchor, selection.head)
    const end = Math.max(selection.anchor, selection.head)
    const caret = start + text.length
    editor.applyEdits(editor.revision(), [{ start, end, text }], {
      selections: [{ anchor: caret, head: caret }],
    })
    editor.setSelections([{ anchor: caret, head: caret }], { reveal: true })
  }

  onCleanup(() => {
    clearTimeout(timer)
    tab.editor = null
  })

  return (
    <View
      style={{ display: "flex", flexDirection: "column", flexGrow: 1, height: 0, minHeight: 0 }}
    >
      <textarea
        testId={`sql-editor-${tab.id}`}
        ref={(controller: TextareaController) => {
          tab.editor = controller
        }}
        placeholder="Write SQL here"
        captureKeys={["enter", "tab"]}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        theme={soloTheme(props.theme())}
        style={{
          flexGrow: 1,
          height: 0,
          minHeight: 0,
          fontFamily: MONO_FONT,
          fontSize: 13,
          lineHeight: 20,
          paddingLeft: 14,
          paddingRight: 14,
          paddingTop: 10,
          paddingBottom: 10,
          color: props.theme().text,
        }}
      />
      <Show when={error()}>
        <Text
          testId="syntax-error"
          style={{
            fontSize: 12,
            color: props.theme().danger,
            flexShrink: 0,
            paddingLeft: 14,
            paddingRight: 14,
            paddingBottom: 6,
            lineClamp: 2,
          }}
        >
          {error()?.message}
        </Text>
      </Show>
    </View>
  )
}
