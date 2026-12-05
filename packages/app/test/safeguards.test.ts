import { describe, expect, test } from "bun:test"
import {
  CONNECTION_COLOURS,
  describeBusyLock,
  evaluateQuerySafeguards,
  resolveConnectionColour,
} from "../src/safeguards.ts"

describe("connection colour (#29)", () => {
  test("resolves valid named colours or hex colours and falls back to null when unset", () => {
    expect(CONNECTION_COLOURS.length).toBeGreaterThan(0)
    expect(resolveConnectionColour("red")).toBe("red")
    expect(resolveConnectionColour("#ff5500")).toBe("#ff5500")
    expect(resolveConnectionColour(undefined)).toBeNull()
    expect(resolveConnectionColour("not-a-color")).toBeNull()
  })
})

describe("evaluateQuerySafeguards (#29)", () => {
  test("requires confirmation for write and unknown statements when confirmWrites is enabled", () => {
    const readOnlyQuery = evaluateQuerySafeguards(
      [{ text: "SELECT * FROM users", kind: "read" }],
      { readOnly: false, confirmWrites: true },
    )
    expect(readOnlyQuery.requiresConfirmation).toBe(false)
    expect(readOnlyQuery.flaggedStatements).toEqual([])

    const writeQuery = evaluateQuerySafeguards(
      [
        { text: "SELECT 1", kind: "read" },
        { text: "DELETE FROM users", kind: "write" },
      ],
      { readOnly: false, confirmWrites: true },
    )
    expect(writeQuery.requiresConfirmation).toBe(true)
    expect(writeQuery.flaggedStatements).toEqual([{ text: "DELETE FROM users", kind: "write" }])

    // Unknown statements are also flagged when confirmWrites is on
    const unknownQuery = evaluateQuerySafeguards(
      [{ text: "CALL custom_proc()", kind: "unknown" }],
      { readOnly: false, confirmWrites: true },
    )
    expect(unknownQuery.requiresConfirmation).toBe(true)
    expect(unknownQuery.flaggedStatements).toHaveLength(1)

    // When confirmWrites is off, no confirmation is required
    const noConfirm = evaluateQuerySafeguards(
      [{ text: "DROP TABLE t", kind: "write" }],
      { readOnly: false, confirmWrites: false },
    )
    expect(noConfirm.requiresConfirmation).toBe(false)
  })
})

describe("describeBusyLock (#29)", () => {
  test("names the other tab holding an open write transaction on the same connection", () => {
    const message = describeBusyLock(
      { kind: "busy", message: "database is locked" },
      "tab-2",
      [
        {
          tabId: "tab-1",
          title: "Migration script",
          state: "ready",
          commitMode: "manual",
          transactionState: "open",
          transactionLost: false,
          lastError: null,
        },
        {
          tabId: "tab-2",
          title: "Ad-hoc query",
          state: "ready",
          commitMode: "auto",
          transactionState: "idle",
          transactionLost: false,
          lastError: null,
        },
      ],
    )

    expect(message).toContain("Migration script")
    expect(message).toContain("open transaction")
  })

  test("falls back to original error message when no other tab holds an open transaction", () => {
    const message = describeBusyLock(
      { kind: "busy", message: "database is locked" },
      "tab-1",
      [
        {
          tabId: "tab-1",
          title: "Main",
          state: "ready",
          commitMode: "auto",
          transactionState: "open",
          transactionLost: false,
          lastError: null,
        },
      ],
    )
    expect(message).toBe("database is locked")
  })
})
