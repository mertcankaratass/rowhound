import type { SoloTheme, SystemAppearance } from "@solo/solid"
import { resolveConnectionColour, type ConnectionColour } from "../safeguards"

/** The monospace font Solo's own themes use on each platform. */
export const MONO_FONT =
  process.platform === "darwin"
    ? "Menlo"
    : process.platform === "win32"
      ? "Consolas"
      : "DejaVu Sans Mono"

/** The colours come from the logo set in `assets/files`: night, paper and ochre. */
export interface ShellTheme {
  readonly appearance: SystemAppearance
  /** The editor and results. */
  readonly bg: string
  readonly sidebarBg: string
  /** Dialogs, menus and inputs. */
  readonly raisedBg: string
  readonly hoverBg: string
  readonly selectedBg: string
  readonly border: string
  readonly inputBorder: string
  readonly text: string
  readonly textMuted: string
  readonly textFaint: string
  /** Fills behind `onAccent` text. */
  readonly accent: string
  readonly accentHover: string
  readonly onAccent: string
  /** The accent for text, carets and focus outlines on the backgrounds above. */
  readonly accentText: string
  readonly danger: string
  readonly success: string
  /** The large hound on the start screen. */
  readonly watermark: string
  readonly syntax: NonNullable<SoloTheme["syntax"]>
}

export const LIGHT_THEME: ShellTheme = {
  appearance: "light",
  bg: "#fffdf8",
  sidebarBg: "#f6f3ec",
  raisedBg: "#ffffff",
  hoverBg: "#ece7db",
  selectedBg: "#e4ddcd",
  border: "#ddd7c9",
  inputBorder: "#928c7e",
  text: "#15161b",
  textMuted: "#5f5b52",
  textFaint: "#7a7568",
  accent: "#e8b645",
  accentHover: "#f0c45e",
  onAccent: "#1b1a17",
  accentText: "#80560a",
  danger: "#b23a22",
  success: "#1e6b4f",
  watermark: "#ebe5d8",
  syntax: {
    keyword: "#80560a",
    string: "#1e6b4f",
    number: "#a5432c",
    boolean: "#a5432c",
    constant: "#a5432c",
    typeName: "#34508f",
    constructor: "#34508f",
    comment: "#7a7568",
    operator: "#5f5b52",
    punctuation: "#5f5b52",
    variable: "#15161b",
    invalid: "#b23a22",
  },
}

export const DARK_THEME: ShellTheme = {
  appearance: "dark",
  bg: "#101116",
  sidebarBg: "#17181e",
  raisedBg: "#1e2027",
  hoverBg: "#23252d",
  selectedBg: "#2c2e37",
  border: "#2a2c35",
  inputBorder: "#6b6d78",
  text: "#e9e4da",
  textMuted: "#a8a399",
  textFaint: "#85817a",
  accent: "#e8b645",
  accentHover: "#f0c45e",
  onAccent: "#1b1a17",
  accentText: "#e8b645",
  danger: "#f0806a",
  success: "#9cd5c6",
  watermark: "#20222a",
  syntax: {
    keyword: "#e8b645",
    string: "#9cd5c6",
    number: "#f2c9b8",
    boolean: "#f2c9b8",
    constant: "#f2c9b8",
    typeName: "#a9b8e8",
    constructor: "#a9b8e8",
    comment: "#85817a",
    operator: "#a8a399",
    punctuation: "#a8a399",
    variable: "#e9e4da",
    invalid: "#f0806a",
  },
}

export function getShellTheme(appearance: SystemAppearance): ShellTheme {
  return appearance === "dark" ? DARK_THEME : LIGHT_THEME
}

/** The same colours for Solo's own inputs, grids and controls. */
export function soloTheme(theme: ShellTheme): SoloTheme {
  return {
    appearance: theme.appearance,
    bg: theme.raisedBg,
    border: theme.border,
    text: theme.text,
    textMuted: theme.textMuted,
    textFaint: theme.textFaint,
    accent: theme.accent,
    caret: theme.accentText,
    syntax: theme.syntax,
  }
}

/** All of these are light enough to carry `onAccent` text. */
const NAMED_COLOURS: Record<string, string> = {
  red: "#ec6a55",
  orange: "#ea8f45",
  amber: "#e8b645",
  green: "#72b886",
  teal: "#5fb8a8",
  blue: "#74a2e6",
  purple: "#b096dc",
  slate: "#98a0b0",
}

/** A connection's colour as `#rrggbb`, or null when it has none. */
export function connectionHex(colour: ConnectionColour | string | null | undefined): string | null {
  const resolved = resolveConnectionColour(colour)
  return resolved === null ? null : (NAMED_COLOURS[resolved] ?? resolved)
}

/** `amount` of `over` painted on `base`, both `#rrggbb`. */
export function mixColours(over: string, base: string, amount: number): string {
  const channel = (hex: string, at: number) => parseInt(hex.slice(at, at + 2), 16)
  const mixed = [1, 3, 5].map((at) =>
    Math.round(channel(over, at) * amount + channel(base, at) * (1 - amount)),
  )
  return `#${mixed.map((value) => value.toString(16).padStart(2, "0")).join("")}`
}

/** Black or cream, whichever reads better on `hex`. A custom connection colour can be dark. */
export function readableOn(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)) as [number, number, number]
  return r * 0.299 + g * 0.587 + b * 0.114 > 128 ? "#1b1a17" : "#fff5ea"
}
