import { STORE_NAMES, type Backend, type StoreName, type Tx } from "./backend.js";

const req = <T>(r: IDBRequest<T>): Promise<T> =>
  new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });

export class IndexedDbBackend implements Backend {
  private constructor(private readonly db: IDBDatabase) {}

  static open(name = "b-agent", factory: IDBFactory = indexedDB): Promise<IndexedDbBackend> {
    return new Promise((ok, no) => {
      const r = factory.open(name, 1);
      r.onupgradeneeded = () => { for (const s of STORE_NAMES) if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s); };
      r.onsuccess = () => {
        r.result.onversionchange = () => r.result.close();
        ok(new IndexedDbBackend(r.result));
      };
      r.onerror = () => no(r.error);
      r.onblocked = () => no(new Error("database upgrade blocked"));
    });
  }

  close(): void { this.db.close(); }

  tx<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return new Promise<T>((ok, no) => {
      const t = this.db.transaction([...STORE_NAMES], "readwrite", { durability: "strict" });
      let value: T;
      let failure: unknown;
      t.oncomplete = () => ok(value);
      t.onabort = () => no(failure ?? t.error ?? new Error("transaction aborted"));
      const s = (n: StoreName) => t.objectStore(n);
      fn({
        get: <V>(n: StoreName, k: string) => req<V | undefined>(s(n).get(k)),
        all: <V>(n: StoreName) => req<V[]>(s(n).getAll()),
        put: async (n, k, v) => { await req(s(n).put(v, k)); },
        del: async (n, k) => { await req(s(n).delete(k)); },
      }).then((v) => { value = v; }, (e: unknown) => {
        failure = e;
        try { t.abort(); } catch { no(e); }
      });
    });
  }
}
