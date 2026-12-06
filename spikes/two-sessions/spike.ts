// Spike #6: two sessions on one SQLite or Zova file.
//
// Session A and session B each run in their own Worker on the same file, each with a busy timeout. Every scenario
// runs for SQLite (bun:sqlite) and Zova (zova-js), in rollback-journal (`delete`) and WAL mode.
//
// 1. B writes while A writes: A opens a write transaction and holds it; B reads, then tries to write. Once with A
//    holding until B's write returns, once with A committing before B's timeout runs out.
// 2. A commits while B reads (review on #40): B starts a `SELECT`, fetches one row and keeps the statement open, as a
//    result grid streaming rows does; A, holding a write transaction, commits. If that fails, B closes its cursor and
//    A commits again.
//
//   bun spike.ts            prints the tables and writes results-<platform>.json
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database as SqliteDatabase } from "bun:sqlite";
import { Database as ZovaDatabase } from "zova-js";

type Engine = "sqlite" | "zova";
type Mode = "delete" | "wal";

interface Reply {
  ok: boolean;
  ms: number;
  error?: { name?: string; code?: string; errno?: unknown; message?: string };
}

const BUSY_TIMEOUT_MS = 1000;
const ENGINES = ["sqlite", "zova"] as const;
const MODES = ["delete", "wal"] as const;

/** Enough rows that a cursor which has fetched one is not finished. */
const SEED =
  "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1000) INSERT INTO t (v) SELECT 'seed ' || i FROM n";

class Session {
  private worker = new Worker(new URL("./session.ts", import.meta.url));
  private next = 0;
  private waiting = new Map<number, (r: Reply) => void>();
  constructor() {
    this.worker.onmessage = (e: MessageEvent) => {
      this.waiting.get(e.data.id)?.(e.data);
      this.waiting.delete(e.data.id);
    };
  }
  send(msg: Record<string, unknown>): Promise<Reply> {
    const id = this.next++;
    return new Promise((resolve) => {
      this.waiting.set(id, resolve);
      this.worker.postMessage({ id, ...msg });
    });
  }
  terminate() {
    this.worker.terminate();
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function createFile(engine: Engine, mode: Mode, path: string) {
  if (engine === "sqlite") {
    const db = new SqliteDatabase(path, { create: true });
    db.exec(`PRAGMA journal_mode = ${mode}`);
    db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)");
    db.exec(SEED);
    db.close();
    return;
  }
  const db = ZovaDatabase.create(path);
  db.setJournalMode(mode);
  db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)");
  db.exec(SEED);
  db.close();
}

const show = (r: Reply) => (r.ok ? `ok after ${r.ms} ms` : `${r.error?.code ?? r.error?.name} after ${r.ms} ms`);

/** Run `body` with sessions A and B open on a fresh file; close and remove everything afterwards. */
async function withSessions<T>(engine: Engine, mode: Mode, body: (a: Session, b: Session) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "rowhound-spike6-"));
  const path = join(dir, engine === "sqlite" ? "test.sqlite" : "test.zova");
  createFile(engine, mode, path);
  const a = new Session();
  const b = new Session();
  try {
    await a.send({ op: "open", engine, path, busyTimeoutMs: BUSY_TIMEOUT_MS });
    await b.send({ op: "open", engine, path, busyTimeoutMs: BUSY_TIMEOUT_MS });
    const out = await body(a, b);
    await a.send({ op: "close" });
    await b.send({ op: "close" });
    return out;
  } finally {
    a.terminate();
    b.terminate();
    await sleep(50);
    rmSync(dir, { recursive: true, force: true });
  }
}

/** 1. A holds a write transaction; B reads, then writes. `releaseAfterMs` set: A commits that long after B starts. */
function bWritesWhileAWrites(engine: Engine, mode: Mode, releaseAfterMs: number | null) {
  return withSessions(engine, mode, async (a, b) => {
    const aBegin = await a.send({ op: "exec", sql: "BEGIN IMMEDIATE; INSERT INTO t (v) VALUES ('from A');" });
    const read = await b.send({ op: "exec", sql: "SELECT count(*) FROM t" });
    const writing = b.send({ op: "exec", sql: "INSERT INTO t (v) VALUES ('from B')" });
    let aCommit: Reply | null = null;
    if (releaseAfterMs !== null) {
      await sleep(releaseAfterMs);
      aCommit = await a.send({ op: "exec", sql: "COMMIT" });
    }
    const write = await writing;
    if (aCommit === null) aCommit = await a.send({ op: "exec", sql: "COMMIT" });
    return {
      engine,
      mode,
      a_releases: releaseAfterMs === null ? "never (holds)" : `after ${releaseAfterMs} ms`,
      a_begin: show(aBegin),
      b_read: show(read),
      b_write: show(write),
      a_commit: show(aCommit),
      b_write_error: write.error ?? null,
    };
  });
}

/** 2. B keeps a `SELECT` open after one row; A, holding a write transaction, commits. Then B closes it; A retries. */
function aCommitsWhileBReads(engine: Engine, mode: Mode) {
  return withSessions(engine, mode, async (a, b) => {
    await a.send({ op: "exec", sql: "BEGIN IMMEDIATE; INSERT INTO t (v) VALUES ('from A');" });
    const cursor = await b.send({ op: "openCursor", sql: "SELECT * FROM t" });
    const commit = await a.send({ op: "exec", sql: "COMMIT" });
    await b.send({ op: "closeCursor" });
    const retry = commit.ok ? null : await a.send({ op: "exec", sql: "COMMIT" });
    return {
      engine,
      mode,
      b_opens_cursor: show(cursor),
      a_commit_while_cursor_open: show(commit),
      a_commit_after_cursor_closed: retry === null ? "not needed" : show(retry),
      a_commit_error: commit.error ?? null,
    };
  });
}

const writes = [];
const cursors = [];
for (const engine of ENGINES) {
  for (const mode of MODES) {
    writes.push(await bWritesWhileAWrites(engine, mode, null));
    writes.push(await bWritesWhileAWrites(engine, mode, 300));
    cursors.push(await aCommitsWhileBReads(engine, mode));
  }
}

const platform = `${process.platform}-${process.arch}`;
console.log(`platform ${platform}, Bun ${Bun.version}, busy timeout ${BUSY_TIMEOUT_MS} ms`);
console.log("\n1. B writes while A holds a write transaction");
console.table(writes.map(({ b_write_error, ...r }) => r));
for (const r of writes) {
  if (r.b_write_error) console.log(`${r.engine}/${r.mode}: B's write error:`, JSON.stringify(r.b_write_error));
}
console.log("\n2. A commits while B has a SELECT open");
console.table(cursors.map(({ a_commit_error, ...r }) => r));
for (const r of cursors) {
  if (r.a_commit_error) console.log(`${r.engine}/${r.mode}: A's commit error:`, JSON.stringify(r.a_commit_error));
}
writeFileSync(
  join(import.meta.dir, `results-${platform}.json`),
  `${JSON.stringify({ platform, bun: Bun.version, busy_timeout_ms: BUSY_TIMEOUT_MS, writes, cursors }, null, 2)}\n`,
);
process.exit(0);
