import type { ActionSummary, DetailsRequest, UserPort } from "../core/engine.js";
import type { RunRecord } from "../core/journal.js";
import { isOneTime, type Status } from "../core/types.js";

/** A question only the user can answer. Both apps render the same set. */
export type Ask =
  | { kind: "approve"; action: ActionSummary; answer(ok: boolean): void }
  | { kind: "press"; action: ActionSummary; answer(r: "continue" | "cancel"): void }
  | { kind: "release"; site: string; names: readonly string[]; answer(ok: boolean): void }
  | { kind: "details"; request: DetailsRequest; answer(r: { values: Readonly<Record<string, string>>; save: boolean } | null): void }
  | { kind: "takeOver"; reason: Status; answer(ok: boolean): void };

export interface RunView {
  readonly status: Status;
  readonly reason: string;
  readonly steps: readonly Status[];
  readonly notices: readonly string[];
  readonly ask: Ask | null;
  readonly result: RunRecord | null;
}
export const NEW_VIEW: RunView = { status: "RUNNING", reason: "", steps: ["RUNNING"], notices: [], ask: null, result: null };
export type ChangeView = (f: (v: RunView) => RunView) => void;

/** Connects the engine to a screen. Each question accepts one answer, and stopping never counts as yes. */
export function createUserPort(change: ChangeView, signal: AbortSignal, saveDetails?: (values: Readonly<Record<string, string>>) => Promise<void>): UserPort {
  const ask = <T>(make: (answer: (v: T) => void) => Ask): Promise<T> => new Promise<T>((ok, no) => {
    const stop = (): void => { change((v) => ({ ...v, ask: null })); no(new Error("stopped")); };
    if (signal.aborted) { stop(); return; }
    signal.addEventListener("abort", stop, { once: true });
    let done = false;
    const answer = (v: T): void => {
      if (done || signal.aborted) return;
      done = true;
      signal.removeEventListener("abort", stop);
      change((x) => ({ ...x, ask: null }));
      ok(v);
    };
    change((v) => ({ ...v, ask: make(answer) }));
  });
  return {
    status: (status, reason) => change((v) => ({ ...v, status, reason, steps: v.status === status ? v.steps : [...v.steps, status].slice(-30) })),
    approve: (action) => ask<boolean>((answer) => ({ kind: "approve", action, answer })),
    press: (action, pressed) => ask<"continue" | "cancel">((answer) => { void pressed.then(() => answer("continue"), () => undefined); return { kind: "press", action, answer }; }),
    release: (site, names) => ask<boolean>((answer) => ({ kind: "release", site, names, answer })),
    details: async (request) => {
      const r = await ask<{ values: Readonly<Record<string, string>>; save: boolean } | null>((answer) => ({ kind: "details", request, answer }));
      if (r?.save) await saveDetails?.(Object.fromEntries(Object.entries(r.values).filter(([k]) => !isOneTime(request.task.operation, k))));
      return r?.values ?? null;
    },
    takeOver: (reason) => ask<boolean>((answer) => ({ kind: "takeOver", reason, answer })),
    notices: (t) => change((v) => ({ ...v, notices: [...new Set([...v.notices, ...t])].slice(0, 20) })),
  };
}
