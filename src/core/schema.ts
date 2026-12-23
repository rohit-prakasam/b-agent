import { OPERATIONS, STEPS, type Goal, type Proposal } from "./types.js";

export class InvalidProposal extends Error {
  constructor(readonly detail: string) { super(`Invalid proposal: ${detail}`); }
}

const KEYS = ["goalId", "step", "operation", "resource", "controlRef", "valueRef", "evidenceRefs", "viewId"] as const;
const VALUE_REF = /^(goal|profile)\.[a-z][a-zA-Z0-9]{0,39}$/;

/** Model output is untrusted. Accept exact fields and types only. */
export function parseProposal(input: unknown, refs: ReadonlySet<string>): Proposal {
  const fail = (detail: string): never => { throw new InvalidProposal(detail); };
  if (typeof input !== "object" || input === null || Array.isArray(input)) return fail("not an object");
  const o = input as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!(KEYS as readonly string[]).includes(k)) fail("unexpected field");
  for (const k of KEYS) if (!Object.hasOwn(o, k)) fail(`missing ${k}`);
  const str = (k: string, max: number): string => {
    const v = o[k];
    return typeof v === "string" && v.length > 0 && v.length <= max ? v : fail(`bad ${k}`);
  };
  const step = STEPS.find((s) => s === o["step"]) ?? fail("bad step");
  const operation = OPERATIONS.find((s) => s === o["operation"]) ?? fail("bad operation");
  const controlRef = o["controlRef"] === null ? null : str("controlRef", 40);
  const valueRef = o["valueRef"] === null ? null : str("valueRef", 60);
  if (valueRef !== null && !VALUE_REF.test(valueRef)) fail("bad valueRef");
  const ev = o["evidenceRefs"];
  if (!Array.isArray(ev) || ev.length > 30 || ev.some((e) => typeof e !== "string")) fail("bad evidenceRefs");
  const evidenceRefs = ev as string[];
  if (step === "finish") {
    if (controlRef !== null || valueRef !== null) fail("finish takes no control");
  } else if (controlRef === null || !refs.has(controlRef)) fail("control is not in the current view");
  if (step === "fill" && valueRef === null) fail("fill needs a valueRef");
  if ((step === "open" || step === "act") && valueRef !== null) fail("valueRef not allowed");
  return {
    goalId: str("goalId", 40), step, operation, resource: str("resource", 200),
    controlRef, valueRef, evidenceRefs, viewId: str("viewId", 40),
  };
}

/** JSON Schema for providers with structured output. Local validation still decides. */
export const PROPOSAL_JSON_SCHEMA = {
  type: "object", additionalProperties: false, required: [...KEYS],
  properties: {
    goalId: { type: "string" },
    step: { type: "string", enum: [...STEPS] },
    operation: { type: "string", enum: [...OPERATIONS] },
    resource: { type: "string" },
    controlRef: { type: ["string", "null"] },
    valueRef: { type: ["string", "null"], description: "goal.<name> or profile.<name>, never a literal value" },
    evidenceRefs: { type: "array", items: { type: "string" } },
    viewId: { type: "string" },
  },
} as const;

/** The same schema with only the names that exist now, so the model cannot invent a task or a control. */
export function proposalSchema(i: { readonly goals: readonly Pick<Goal, "goalId" | "operation" | "resource">[]; readonly doneGoals: readonly string[]; readonly controlRefs: ReadonlySet<string>; readonly viewId: string }): object {
  const open = i.goals.filter((g) => !i.doneGoals.includes(g.goalId));
  const one = (v: readonly string[]): object => ({ type: "string", enum: [...new Set(v)] });
  return {
    ...PROPOSAL_JSON_SCHEMA,
    properties: {
      ...PROPOSAL_JSON_SCHEMA.properties,
      goalId: one(open.map((g) => g.goalId)), operation: one(open.map((g) => g.operation)), resource: one(open.map((g) => g.resource)),
      controlRef: { type: ["string", "null"], enum: [...i.controlRefs, null] }, viewId: one([i.viewId]),
    },
  };
}
