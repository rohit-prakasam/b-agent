export type StoreName = "runs" | "operations" | "grants" | "events" | "knowledge";
export const STORE_NAMES: readonly StoreName[] = ["runs", "operations", "grants", "events", "knowledge"];

export interface Tx {
  get<T>(store: StoreName, key: string): Promise<T | undefined>;
  all<T>(store: StoreName): Promise<T[]>;
  put(store: StoreName, key: string, value: unknown): Promise<void>;
  del(store: StoreName, key: string): Promise<void>;
}

/**
 * Runs `fn` in one atomic, serialized read-write transaction. If `fn` throws,
 * nothing is kept. `fn` may await only `Tx` methods.
 */
export interface Backend {
  tx<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
}

export class MemoryBackend implements Backend {
  data = new Map<string, string>();
  private tail: Promise<unknown> = Promise.resolve();

  tx<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    const run = this.tail.then(async () => {
      const copy = new Map(this.data);
      const key = (s: StoreName, k: string) => `${s}\u0000${k}`;
      const out = await fn({
        get: async <T>(s: StoreName, k: string) => {
          const v = copy.get(key(s, k));
          return v === undefined ? undefined : (JSON.parse(v) as T);
        },
        all: async <T>(s: StoreName) =>
          [...copy].filter(([k]) => k.startsWith(`${s}\u0000`)).sort(([a], [b]) => (a < b ? -1 : 1)).map(([, v]) => JSON.parse(v) as T),
        put: async (s, k, v) => { copy.set(key(s, k), JSON.stringify(v)); },
        del: async (s, k) => { copy.delete(key(s, k)); },
      });
      this.data = copy;
      return out;
    });
    this.tail = run.catch(() => undefined);
    return run;
  }
}
