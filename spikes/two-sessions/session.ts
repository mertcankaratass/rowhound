// One database session in its own Worker, as Rowhound runs each editor tab (#6).
// The main thread sends commands; every reply carries what happened and how long it took.
import { Database as SqliteDatabase } from "bun:sqlite";
import { Database as ZovaDatabase } from "zova-js";

declare const self: Worker;

type Engine = "sqlite" | "zova";

interface Conn {
  exec(sql: string): void;
  /** Start `sql` and fetch one row, leaving the statement open, as a result grid streaming rows does. */
  openCursor(sql: string): void;
  closeCursor(): void;
  close(): void;
}

let conn: Conn | null = null;

function open(engine: Engine, path: string, busyTimeoutMs: number): Conn {
  if (engine === "sqlite") {
    const db = new SqliteDatabase(path);
    db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs}`);
    let cursor: IterableIterator<unknown> | null = null;
    return {
      exec: (sql) => db.exec(sql),
      openCursor: (sql) => {
        cursor = db.prepare(sql).iterate();
        cursor.next();
      },
      closeCursor: () => {
        cursor?.return?.();
        cursor = null;
      },
      close: () => db.close(),
    };
  }
  const db = ZovaDatabase.open(path, { busyTimeoutMs });
  let stmt: ReturnType<ZovaDatabase["prepare"]> | null = null;
  return {
    exec: (sql) => db.exec(sql),
    openCursor: (sql) => {
      stmt = db.prepare(sql);
      stmt.step();
    },
    closeCursor: () => {
      stmt?.close();
      stmt = null;
    },
    close: () => db.close(),
  };
}

function errorInfo(e: unknown) {
  const err = e as { code?: unknown; errno?: unknown; status?: unknown; name?: string; message?: string };
  return {
    name: err.name,
    code: err.code === undefined ? undefined : String(err.code),
    errno: err.errno === undefined ? err.status : err.errno,
    message: err.message,
  };
}

self.onmessage = (event: MessageEvent) => {
  const { id, op, engine, path, busyTimeoutMs, sql } = event.data;
  const started = performance.now();
  try {
    if (op === "open") conn = open(engine, path, busyTimeoutMs);
    else if (op === "exec") conn?.exec(sql);
    else if (op === "openCursor") conn?.openCursor(sql);
    else if (op === "closeCursor") conn?.closeCursor();
    else if (op === "close") {
      conn?.close();
      conn = null;
    }
    self.postMessage({ id, ok: true, ms: Math.round(performance.now() - started) });
  } catch (e) {
    self.postMessage({ id, ok: false, ms: Math.round(performance.now() - started), error: errorInfo(e) });
  }
};
