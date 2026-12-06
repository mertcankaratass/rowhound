# Spike #6: two sessions on one SQLite or Zova file

Each editor tab gets its own session in its own Worker. This spike checks what
happens when two of them use the same file and one of them writes.

## What it does

`spike.ts` starts two Workers (`session.ts`), A and B, on the same file. Each
opens its own connection with a 1000 ms busy timeout:

- SQLite through `bun:sqlite`, with `PRAGMA busy_timeout`;
- Zova through `zova-js` 1.6.0, with `busyTimeoutMs`.

The file starts with 1000 rows. Every scenario runs for both engines, in
rollback-journal (`delete`) and WAL mode.

1. **B writes while A writes.**
   1. A runs `BEGIN IMMEDIATE` and an `INSERT`, and keeps the transaction open.
   2. B reads (`SELECT count(*)`, which finishes).
   3. B writes (`INSERT`).
   4. A commits: either only after B's write returns ("never"), or 300 ms
      after B starts writing.
2. **A commits while B reads.**
   1. A runs `BEGIN IMMEDIATE` and an `INSERT`.
   2. B starts `SELECT * FROM t`, fetches one row and keeps the statement
      open, as a result grid streaming rows does.
   3. A commits.
   4. If that fails, B closes its statement and A commits again.

```sh
cd spikes/two-sessions
bun install
bun spike.ts        # prints the tables and writes results-<platform>.json
```

## Results

Bun 1.4.5. The raw numbers are in `results-win32-x64.json` and
`results-linux-x64.json`. The macOS arm64 numbers are from the review on #40:
SQLite only, from a copy of the script without Zova.

### 1. B writes while A holds a write transaction

| Engine | Mode | A commits | B reads | B writes: Windows x64 | B writes: Linux x64 | B writes: macOS arm64 |
|---|---|---|---|---|---|---|
| SQLite | delete | never | ok | `SQLITE_BUSY` after 1162 ms | `SQLITE_BUSY` after 1004 ms | `SQLITE_BUSY` after 1085 ms |
| SQLite | delete | after 300 ms | ok | ok after 330 ms | ok after 339 ms | |
| SQLite | wal | never | ok | `SQLITE_BUSY` after 1171 ms | `SQLITE_BUSY` after 1004 ms | `SQLITE_BUSY` after 1074 ms |
| SQLite | wal | after 300 ms | ok | ok after 329 ms | ok after 333 ms | |
| Zova | delete | never | ok | `ZOVA_BUSY` after 1185 ms | `ZOVA_BUSY` after 1009 ms | not run |
| Zova | delete | after 300 ms | ok | ok after 322 ms | ok after 337 ms | not run |
| Zova | wal | never | ok | `ZOVA_BUSY` after 1181 ms | `ZOVA_BUSY` after 1003 ms | not run |
| Zova | wal | after 300 ms | ok | ok after 326 ms | ok after 334 ms | not run |

### 2. A commits while B has a `SELECT` open

| Engine | Mode | A's commit: Windows x64 | A's commit: Linux x64 | A's commit: macOS arm64 | After B closes its statement |
|---|---|---|---|---|---|
| SQLite | delete | `SQLITE_BUSY` after 1171 ms | `SQLITE_BUSY` after 1003 ms | `SQLITE_BUSY` after 1085 ms | A's commit goes through |
| SQLite | wal | ok after 4 ms | ok after 5 ms | ok | not needed |
| Zova | delete | `ZOVA_BUSY` after 1157 ms | `ZOVA_BUSY` after 1003 ms | not run | A's commit goes through |
| Zova | wal | ok after 4 ms | ok after 4 ms | not run | not needed |

The errors:

- SQLite: `SQLiteError`, `code: "SQLITE_BUSY"`, `errno: 5`, "database is locked".
- Zova: `ZovaError`, `code: "ZOVA_BUSY"`, `status: 10`, "ZOVA_BUSY: database is locked".

## What the results show

- **SQLite and Zova behave the same**, on every platform run.
- **A write waits for the busy timeout, then fails with `busy`.** While A
  holds a write transaction, B's write waits and then fails. If A commits
  before the timeout runs out, B's write goes through. This holds in both
  modes.
- **Reading does not block in one direction, but it does in the other:**
  - A statement that finishes, like B's `SELECT count(*)` in scenario 1, reads
    fine while A holds the write lock, in both modes.
  - **In `delete` mode, an open statement blocks the writer's `COMMIT`.**
    B's unfinished `SELECT` holds a SHARED lock, so A's `COMMIT` can't take
    its EXCLUSIVE lock. A's `COMMIT` waits for the busy timeout and fails.
    The transaction stays open, and the `COMMIT` goes through once B closes
    its statement. So the tab that stops a write can be one that is only
    reading, with a result grid that hasn't fetched every row. This matters
    for #29 (naming the tab that holds the lock) and for #14 and #15.
  - **In WAL mode it doesn't:** A's `COMMIT` goes through while B's
    statement is open.
- **The busy wait runs over the timeout by different amounts:** about
  160–185 ms on Windows, about 80 ms on macOS, and 3–9 ms on Linux. This is
  probably the sleep granularity of the busy handler's retry loop, not a
  difference in file locking. That is a guess, not tested here. Don't design
  around the exact numbers.

## Not covered

- macOS: the Zova half has not been run. The SQLite half was run in the
  review on #40.
- Linux ran in Docker (`oven/bun:1.4.5`, overlay filesystem), not on a Linux
  desktop.
- This is plain `bun spike.ts`, not a `bun build --compile` executable (that
  is #3).
