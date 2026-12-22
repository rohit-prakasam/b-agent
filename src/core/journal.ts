import type { Backend, Tx } from "../storage/backend.js";
import { Knowledge } from "./knowledge.js";
import type { Evidence, Goal, Operation, OperationState, PrivacyMode, ProfileName, Status } from "./types.js";

export interface RunRecord {
  readonly runId: string;
  readonly createdAt: number;
  readonly profile: ProfileName;
  readonly privacyMode: PrivacyMode;
  readonly origins: readonly string[];
  readonly startUrl: string;
  readonly goals: readonly Goal[];
  readonly outcomes: Readonly<Record<string, GoalOutcome>>;
  readonly status: Status;
  readonly steps: number;
  readonly tokens: number;
  readonly activeMs: number;
  /** Set by the host: browser tab or WebView that belongs to this run. */
  readonly hostRef: string | null;
  readonly versions: Readonly<Record<string, string>>;
}

export interface GoalOutcome {
  readonly status: "DONE" | "NOT_DONE" | "UNKNOWN" | "AT_PAYMENT";
  readonly reason: string;
  readonly evidence: readonly string[];
}

export interface OperationRecord {
  readonly operationId: string;
  readonly runId: string;
  readonly goalId: string;
  readonly operation: Operation;
  readonly resource: string;
  /** Same site, operation and resource. Blocks a repeat in any run. */
  readonly effectKey: string;
  readonly fingerprint: string;
  readonly evidence: Evidence;
  readonly state: OperationState;
  readonly updatedAt: number;
}

interface GrantRecord {
  readonly grantId: string;
  readonly operationId: string;
  readonly runId: string;
  readonly fingerprint: string;
  readonly state: "APPROVED" | "CONSUMED" | "VOID";
  readonly expiresAt: number;
}

export interface EventRecord {
  readonly runId: string;
  readonly step: number;
  readonly at: number;
  readonly action: string;
  readonly detail: Readonly<Record<string, string | number | boolean | null>>;
}

const NEXT: Readonly<Record<OperationState, readonly OperationState[]>> = {
  PREPARED: ["AWAITING_APPROVAL", "HANDED_OVER", "CANCELLED"],
  AWAITING_APPROVAL: ["APPROVED", "REFUSED", "CANCELLED"],
  APPROVED: ["PENDING", "CANCELLED"],
  HANDED_OVER: ["VERIFIED", "NOT_APPLIED", "UNKNOWN"],
  PENDING: ["VERIFIED", "NOT_APPLIED", "UNKNOWN"],
  UNKNOWN: ["VERIFIED", "NOT_APPLIED"],
  VERIFIED: [], NOT_APPLIED: [], REFUSED: [], CANCELLED: [],
};
const UNRESOLVED: ReadonlySet<OperationState> = new Set<OperationState>(["PENDING", "HANDED_OVER", "UNKNOWN"]);
export const isUnresolved = (s: OperationState): boolean => UNRESOLVED.has(s);

export class JournalError extends Error {}

export class Journal {
  readonly knowledge: Knowledge;
  constructor(private readonly backend: Backend, private readonly now: () => number = Date.now) { this.knowledge = new Knowledge(backend, now); }

  saveRun(run: RunRecord): Promise<void> { return this.backend.tx((t) => t.put("runs", run.runId, run)); }
  getRun(id: string): Promise<RunRecord | undefined> { return this.backend.tx((t) => t.get<RunRecord>("runs", id)); }
  async listRuns(): Promise<RunRecord[]> {
    return (await this.backend.tx((t) => t.all<RunRecord>("runs"))).sort((a, b) => b.createdAt - a.createdAt);
  }
  updateRun(id: string, patch: Partial<RunRecord>): Promise<RunRecord> {
    return this.backend.tx(async (t) => {
      const run = await t.get<RunRecord>("runs", id);
      if (!run) throw new JournalError("run not found");
      const next = { ...run, ...patch, runId: run.runId };
      await t.put("runs", id, next);
      return next;
    });
  }

  prepare(op: Omit<OperationRecord, "state" | "updatedAt">): Promise<void> {
    return this.backend.tx(async (t) => {
      const ops = await t.all<OperationRecord>("operations");
      if (ops.some((o) => isUnresolved(o.state) && (o.runId === op.runId || o.effectKey === op.effectKey))) {
        throw new JournalError("PENDING_EFFECT");
      }
      if (ops.some((o) => o.operationId === op.operationId)) throw new JournalError("duplicate operation");
      await t.put("operations", op.operationId, { ...op, state: "PREPARED", updatedAt: this.now() });
    });
  }

  private async move(t: Tx, id: string, to: OperationState): Promise<OperationRecord> {
    const op = await t.get<OperationRecord>("operations", id);
    if (!op || !NEXT[op.state].includes(to)) throw new JournalError(`illegal transition ${op?.state} to ${to}`);
    if (to === "HANDED_OVER") await this.assertFree(t, op);
    const next = { ...op, state: to, updatedAt: this.now() };
    await t.put("operations", id, next);
    return next;
  }
  private async assertFree(t: Tx, op: OperationRecord): Promise<void> {
    const ops = await t.all<OperationRecord>("operations");
    if (ops.some((o) => o.operationId !== op.operationId && isUnresolved(o.state) && (o.runId === op.runId || o.effectKey === op.effectKey))) {
      throw new JournalError("PENDING_EFFECT");
    }
  }

  /** Any transition except approval and dispatch, which have their own methods. */
  transition(id: string, to: Exclude<OperationState, "APPROVED" | "PENDING" | "PREPARED">): Promise<OperationRecord> {
    return this.backend.tx((t) => this.move(t, id, to));
  }

  approve(id: string, grantId: string, ttlMs: number): Promise<void> {
    return this.backend.tx(async (t) => {
      const op = await this.move(t, id, "APPROVED");
      const grant: GrantRecord = {
        grantId, operationId: id, runId: op.runId, fingerprint: op.fingerprint, state: "APPROVED", expiresAt: this.now() + ttlMs,
      };
      if (await t.get("grants", grantId)) throw new JournalError("duplicate grant");
      await t.put("grants", grantId, grant);
    });
  }

  /**
   * Uses the approval and marks the operation as possibly sent, in one step.
   * Dispatch only if this returns true.
   */
  consume(grantId: string, operationId: string, fingerprint: string): Promise<boolean> {
    return this.backend.tx(async (t) => {
      const grant = await t.get<GrantRecord>("grants", grantId);
      const op = await t.get<OperationRecord>("operations", operationId);
      if (!grant || !op || grant.state !== "APPROVED" || grant.operationId !== operationId ||
        grant.fingerprint !== fingerprint || op.fingerprint !== fingerprint ||
        grant.expiresAt <= this.now() || op.state !== "APPROVED") return false;
      await this.assertFree(t, op);
      await t.put("grants", grantId, { ...grant, state: "CONSUMED" });
      await t.put("operations", operationId, { ...op, state: "PENDING", updatedAt: this.now() });
      return true;
    });
  }

  /** After a pause or restart no earlier approval may be used. */
  voidUnused(runId: string): Promise<void> {
    return this.backend.tx(async (t) => {
      for (const g of await t.all<GrantRecord>("grants")) {
        if (g.runId === runId && g.state === "APPROVED") await t.put("grants", g.grantId, { ...g, state: "VOID" });
      }
      for (const o of await t.all<OperationRecord>("operations")) {
        if (o.runId === runId && (o.state === "PREPARED" || o.state === "AWAITING_APPROVAL" || o.state === "APPROVED")) {
          await t.put("operations", o.operationId, { ...o, state: "CANCELLED", updatedAt: this.now() });
        }
      }
    });
  }

  async unresolved(match: { runId: string } | { effectKey: string }): Promise<OperationRecord[]> {
    const ops = await this.backend.tx((t) => t.all<OperationRecord>("operations"));
    return ops.filter((o) => isUnresolved(o.state) && ("runId" in match ? o.runId === match.runId : o.effectKey === match.effectKey));
  }
  operations(runId: string): Promise<OperationRecord[]> {
    return this.backend.tx(async (t) => (await t.all<OperationRecord>("operations")).filter((o) => o.runId === runId));
  }

  log(runId: string, action: string, detail: EventRecord["detail"] = {}): Promise<void> {
    return this.backend.tx(async (t) => {
      const n = (await t.all<EventRecord>("events")).filter((e) => e.runId === runId).length + 1;
      await t.put("events", `${runId}:${String(n).padStart(6, "0")}`, { runId, step: n, at: this.now(), action, detail });
    });
  }
  async events(runId: string): Promise<EventRecord[]> {
    const all = await this.backend.tx((t) => t.all<EventRecord>("events"));
    return all.filter((e) => e.runId === runId).sort((a, b) => a.step - b.step);
  }

  /** Returns false if an unresolved operation blocks deletion and `force` is not set. */
  deleteRun(runId: string, force = false): Promise<boolean> {
    return this.backend.tx(async (t) => {
      const ops = (await t.all<OperationRecord>("operations")).filter((o) => o.runId === runId);
      if (!force && ops.some((o) => isUnresolved(o.state))) return false;
      for (const o of ops) await t.del("operations", o.operationId);
      for (const g of await t.all<GrantRecord>("grants")) if (g.runId === runId) await t.del("grants", g.grantId);
      for (const e of await t.all<EventRecord>("events")) if (e.runId === runId) await t.del("events", `${runId}:${String(e.step).padStart(6, "0")}`);
      await t.del("runs", runId);
      return true;
    });
  }

  async purge(maxAgeMs: number): Promise<number> {
    let n = 0;
    for (const r of await this.listRuns()) if (r.createdAt < this.now() - maxAgeMs && await this.deleteRun(r.runId)) n++;
    return n;
  }
}
