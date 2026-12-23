import { FORM_OPERATIONS } from "../core/fields.js";
import type { Planner } from "./adapters.js";

interface Ctl { ref: string; kind: string; label: string; enabled: boolean; in?: string; filled?: boolean; required?: boolean }

/**
 * Rule-based planner for demo mode. It uses the same input and passes the same
 * checks as a model, and needs no key or network.
 */
export function scriptedPlanner(): Planner {
  return {
    name: "demo",
    async propose(i) {
      const goal = i.goals.find((g) => !i.doneGoals.includes(g.goalId)) ?? i.goals[0];
      if (!goal) throw new Error("no goal");
      const lines = i.page.split("\n");
      const parse = <T>(p: string): T[] => lines.filter((l) => l.startsWith(p)).flatMap((l) => { try { return [JSON.parse(l.slice(p.length)) as T]; } catch { return []; } });
      const refused = i.feedback.join(" ");
      const controls = parse<Ctl>("control: ").filter((c) => c.enabled && i.controlRefs.has(c.ref) && !refused.includes(`${c.ref} `));
      const key = goal.resource.toLowerCase().replace(/[^a-z0-9]/g, "");
      const has = (t: string): boolean => t.toLowerCase().replace(/[^a-z0-9 ]/g, "").split(/ +/).some((w, n, a) => w === key || `${w}${a[n + 1] ?? ""}` === key) || t.toLowerCase().includes(goal.resource.toLowerCase());
      const recs = parse<{ ref: string; text?: string; matches?: string[] }>("record: ").filter((r) => r.matches?.includes(goal.goalId) || has(r.text ?? "")).map((r) => r.ref);
      const base = { goalId: goal.goalId, operation: goal.operation, resource: goal.resource, evidenceRefs: recs.slice(0, 5), viewId: i.viewId, valueRef: null as string | null };
      const out = (step: string, controlRef: string | null, valueRef: string | null = null) => ({ output: { ...base, step, controlRef, valueRef }, tokens: 0 });

      if (goal.operation === "READ" && recs.length > 0) return out("finish", null);
      for (const c of controls.filter((x) => x.kind === "text" && !x.filled)) {
        const words = c.label.toLowerCase();
        const ref = i.valueRefs.find((v) => { const n = v.split(".")[1]?.replace(/([A-Z])/g, " $1").toLowerCase() ?? ""; return n !== "" && words.includes(n); });
        if (ref) return out("fill", c.ref, ref);
      }
      const verb: Record<string, RegExp> = {
        REGISTER_COURSE: /^(register|enrol)/i, DROP_COURSE: /^(drop|withdraw)/i, REACH_PAYMENT: /checkout|proceed|buy now/i,
        SELECT_ITEM: /^add to/i, SUBMIT_FORM: /^(submit|send|register|apply)/i, SUBMIT_LEAVE: /^(submit|apply)/i, DOWNLOAD: /download/i, UPDATE_PROFILE: /^(save|update)/i,
        SEND_EMAIL: /^send/i, CREATE_EVENT: /^(save|create|new)/i, OPEN_TICKET: /^(submit|raise|send)/i, PAY_BILL: /^(proceed|recharge)/i, CANCEL_SUBSCRIPTION: /^(cancel .*(subscription|membership)|confirm cancel)/i,
      };
      const act = controls.find((c) => (c.kind === "submit" || c.kind === "button") && verb[goal.operation]?.test(c.label) && (c.in === undefined || recs.includes(c.in) || (recs.length === 0 && goal.operation !== "SUBMIT_FORM")));
      if (act) return out("act", act.ref);
      const next = FORM_OPERATIONS.has(goal.operation) ? controls.find((c) => (c.kind === "submit" || c.kind === "button") && /^(save and |save & )?(next|continue)\b/i.test(c.label)) : undefined;
      if (next) return out("open", next.ref);
      const start: Record<string, RegExp> = { SEND_EMAIL: /^compose/i, CREATE_EVENT: /^new event/i, OPEN_TICKET: /^raise a ticket/i };
      const link = controls.find((c) => c.kind === "link" && start[goal.operation]?.test(c.label)) ?? controls.find((c) => c.kind === "link" && (has(c.label) || recs.includes(c.in ?? "")))
        ?? controls.find((c) => c.kind === "link" && /course|register|shop|form|cart|event/i.test(c.label));
      return link ? out("open", link.ref) : out("finish", null);
    },
  };
}
