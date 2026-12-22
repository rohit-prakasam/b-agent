import type { Backend, StoreName, Tx } from "./backend.js";

/** Minimal database contract, implemented by the Android host. One connection only. */
export interface SqlDatabase {
  exec(sql: string): Promise<void>;
  run(sql: string, params: readonly (string | number)[]): Promise<void>;
  all(sql: string, params: readonly (string | number)[]): Promise<{ value: string }[]>;
}

export class SqliteBackend implements Backend {
  private tail: Promise<unknown> = Promise.resolve();
  private constructor(private readonly db: SqlDatabase) {}

  static async open(db: SqlDatabase): Promise<SqliteBackend> {
    await db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;");
    await db.exec("CREATE TABLE IF NOT EXISTS docs (store TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (store, key)) WITHOUT ROWID;");
    return new SqliteBackend(db);
  }

  tx<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    const run = this.tail.then(async () => {
      const db = this.db;
      await db.exec("BEGIN IMMEDIATE");
      try {
        const out = await fn({
          get: async <V>(s: StoreName, k: string) => {
            const [row] = await db.all("SELECT value FROM docs WHERE store = ? AND key = ?", [s, k]);
            return row ? (JSON.parse(row.value) as V) : undefined;
          },
          all: async <V>(s: StoreName) =>
            (await db.all("SELECT value FROM docs WHERE store = ? ORDER BY key", [s])).map((r) => JSON.parse(r.value) as V),
          put: (s, k, v) => db.run("INSERT INTO docs (store, key, value) VALUES (?, ?, ?) ON CONFLICT (store, key) DO UPDATE SET value = excluded.value", [s, k, JSON.stringify(v)]),
          del: (s, k) => db.run("DELETE FROM docs WHERE store = ? AND key = ?", [s, k]),
        });
        await db.exec("COMMIT");
        return out;
      } catch (e) {
        await db.exec("ROLLBACK").catch(() => undefined);
        throw e;
      }
    });
    this.tail = run.catch(() => undefined);
    return run;
  }
}
