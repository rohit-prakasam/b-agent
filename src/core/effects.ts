import { FORM_OPERATIONS, isNext } from "./fields.js";
import { mentions } from "./text.js";
import { PAYMENT_OPERATIONS, SENDS_FORM, type ControlEffect, type ControlInfo, type Evidence, type Goal, type Operation, type RecordInfo, type Snapshot } from "./types.js";

/**
 * What a control does and whether it matches the goal, judged by trusted code.
 * Labels come from the page and can lie, so a label can only make a control
 * look more dangerous or fail to match. It can never grant permission.
 */
const MATCH: Readonly<Partial<Record<Operation, RegExp>>> = {
  REGISTER_COURSE: /\b(register|enrol+|add course|join|confirm (my |the |your )?(registration|enrol+ment))\b/i,
  DROP_COURSE: /\b(drop|withdraw|unenrol+|unregister|remove|confirm (my |the |your )?withdrawal)\b/i,
  PAY_FEE: /\bpay\b/i,
  SUBMIT_LEAVE: /\b(submit|apply|send|request)\b/i,
  REACH_PAYMENT: /\b(checkout|check out|proceed|continue|book|buy now|next)\b/i,
  SUBMIT_FORM: /\b(submit|send|apply|book|confirm|register|sign up|finish|save|request)\b/i,
  UPDATE_PROFILE: /\b(save|update)\b/i,
  SELECT_ITEM: /\b(add to (cart|bag|basket)|select|choose)\b/i,
  DOWNLOAD: /\b(download|export|save|pdf|receipt)\b/i,
  SEND_EMAIL: /^\W*send( (e-?mail|mail|message|now))?\W*$/i,
  CREATE_EVENT: /^\W*(save|create|schedule|add|send|book|done|confirm)( (the )?(event|meeting|invite|invitations?|invites|to calendar|& send|and send))?\W*$/i,
  OPEN_TICKET: /^\W*(submit|send|raise|create|open|log|file|register|lodge)( (a |the |my |your )?((support |service )?(ticket|request|complaint|grievance|case|issue)))?\W*$/i,
  PAY_BILL: /\b(checkout|check out|proceed|continue|recharge|top ?-?up|next)\b/i,
  // A plain "Cancel" usually closes something, so it never matches.
  CANCEL_SUBSCRIPTION: /\b(cancel (my |the |your )?([\w+]+ )?(subscription|membership|plan|(free )?trial|auto-?renew(al)?)|(confirm|finish|complete) cancell?ation|unsubscribe|end (my |the |your )?(subscription|membership)|turn off auto-?renew(al)?)\b/i,
};
export const labelFits = (goal: Goal, c: ControlInfo): boolean => MATCH[goal.operation]?.test(c.label) ?? false;
/** Buttons that open an empty form for the task. They are not the final button, even if they sound like it. */
const OPENS: Readonly<Partial<Record<Operation, RegExp>>> = {
  SEND_EMAIL: /^\W*(compose|new (e-?mail|mail|message))\W*$/i, OPEN_DRAFT: /^\W*(compose|new (e-?mail|mail|message))\W*$/i, CREATE_EVENT: /^\W*((new|create|add|schedule)( (a |an )?(new )?(event|meeting))?)\W*$/i,
  OPEN_TICKET: /^\W*((new|raise|create|open|file|log|lodge)( (a |an )?(new )?((support |service )?(ticket|request|complaint|grievance|case)))?)\W*$/i,
};
export const opensForm = (goal: Goal, c: ControlInfo, hasFields: boolean): boolean => !hasFields && !c.form && (c.kind === "button" || c.kind === "submit") && (OPENS[goal.operation]?.test(c.label) ?? false);
const DANGER = /\b(delete|remove|drop|withdraw|unenrol+|unregister|unsubscribe|deactivate|cancel (my |the |your )?([\w+]+ )?(order|booking|account|registration|subscription|membership|plan|(free )?trial|appointment|reservation|ticket|auto-?renew(al)?)|end (my |the |your )?(subscription|membership)|turn off auto-?renew(al)?|transfer|log ?out|sign ?out)\b/i;
const MONEY = /\b(pay( now| rs| ₹| \$|ment)?|place (the |my |your )?order|complete (the |my |your )?(purchase|order)|buy now|donate|transfer)\b/i;
const COMMITS = /\b(submit|send|apply|register|enrol+|book|confirm|order|save|update|accept|agree|sign up|post|publish|finish|request|check ?out|proceed)\b/i;
const SAFE = /^\W*(search|find|go|filter|sort|apply filters?|show|view|details|more|load more|next|previous|prev|back|close|dismiss|cancel|no thanks|not now|later|skip|menu|expand|collapse|open|browse|add to (cart|bag|basket)|select|choose|see all|clear|×|x)\b/i;

const SECRET_AUTOCOMPLETE = /^(cc-|one-time-code|current-password|new-password)/;
const CARD_FIELD = /\b(card ?(number|no)|cvv|cvc|expiry|upi pin|atm pin|net ?banking)\b/i;

export function isForbiddenField(c: ControlInfo): boolean {
  return c.kind === "secret" || c.kind === "file" || c.autocomplete.split(/\s+/).some((t) => SECRET_AUTOCOMPLETE.test(t)) || CARD_FIELD.test(`${c.label} ${c.name.replace(/[_-]/g, " ")}`);
}

export function effectOf(c: ControlInfo, goal: Goal): ControlEffect {
  if (c.kind === "text" || c.kind === "select" || c.kind === "checkbox" || c.kind === "radio" || c.kind === "secret" || c.kind === "file") {
    return isForbiddenField(c) ? "forbidden" : "reversible";
  }
  const own = MATCH[goal.operation]?.test(c.label) ?? false;
  const cancels = goal.operation === "CANCEL_SUBSCRIPTION";
  if (DANGER.test(c.label) && !(goal.operation === "DROP_COURSE" && own)) {
    // "Cancel subscription and delete account" does more than the task allows.
    if (!cancels || !own || DANGER.test(c.label.replace(MATCH.CANCEL_SUBSCRIPTION as RegExp, " "))) return "forbidden";
  }
  if (cancels && own) return c.kind === "link" ? "unknown" : "consequential";
  // Next to a cancellation, a plain "Cancel" can mean either answer.
  if (cancels && /^\W*cancel\b/i.test(c.label)) return "unknown";
  if (MONEY.test(c.label) && goal.operation !== "PAY_FEE" && !(PAYMENT_OPERATIONS.has(goal.operation) && /\b(proceed|checkout|continue|buy now)\b/i.test(c.label))) return "forbidden";
  if (c.kind === "link") {
    if (c.href === null || !/^https?:/i.test(c.href)) return SAFE.test(c.label) ? "reversible" : "unknown";
    if (goal.operation === "DOWNLOAD" || !COMMITS.test(c.label)) return "none";
    // A plain link can still change something. If it sounds like it does, the user follows it.
    return /[?&/](action|do|register|drop|confirm|submit|pay)\b/i.test(c.href) && own ? "consequential" : "unknown";
  }
  // Moving to the next page of a form sends data, but it is not the final step. The user decides, or an adapter does.
  if (FORM_OPERATIONS.has(goal.operation) && isNext(c) && c.form?.method !== "get") return "unknown";
  // Words such as "Open" are harmless elsewhere, but here they can send the request.
  if (own && !isNext(c) && (goal.operation === "PAY_BILL" || goal.operation === "SEND_EMAIL" || goal.operation === "CREATE_EVENT" || goal.operation === "OPEN_TICKET")) return "consequential";
  if (c.form) {
    if (c.form.method === "post") return goal.operation === "SELECT_ITEM" && own ? "reversible" : "consequential";
    if (c.form.method === "get" && !c.form.scripted) return COMMITS.test(c.label) && !SAFE.test(c.label) ? "consequential" : "reversible";
  }
  if (SAFE.test(c.label)) return "reversible";
  return COMMITS.test(c.label) ? "consequential" : "unknown";
}

export interface Binding {
  readonly evidence: Evidence;
  readonly record: RecordInfo | null;
  readonly why: string;
  /** The page positively shows a different item or destination. Never offer this control. */
  readonly mismatch: boolean;
}

export interface SiteAdapter {
  readonly id: string;
  readonly origin: string;
  /** Must check the exact page structure and return false on any difference. */
  covers(goal: Goal, control: ControlInfo, snap: Snapshot): boolean;
  /** True if this "Next" button is reviewed and only saves a draft. */
  savesDraft?(control: ControlInfo, snap: Snapshot): boolean;
}

/** Form fields whose name means "this is the item". */
const ITEM_FIELD = /(course|subject|item|product|sku|fee|leave|code|id)$/i;

export function bindEvidence(goal: Goal, c: ControlInfo, snap: Snapshot, origins: readonly string[], adapters: readonly SiteAdapter[] = []): Binding {
  const record = snap.records.find((r) => r.ref === c.recordRef) ?? null;
  const l3 = (why: string): Binding => ({ evidence: "L3", record, why, mismatch: false });
  const wrong = (why: string): Binding => ({ evidence: "L3", record, why, mismatch: true });
  if (!(MATCH[goal.operation]?.test(c.label) ?? false)) return l3("The button text does not match the task");
  if (!c.form || c.form.scripted) return l3("The page hides where this button sends data");
  let action: URL;
  try { action = new URL(c.form.action, snap.url); } catch { return l3("The form address is not valid"); }
  if (!origins.includes(action.origin)) return wrong("The form sends data to another site");

  if (!FORM_OPERATIONS.has(goal.operation)) {
    // The record must name this item and no sibling record may claim the same identity.
    const inRecord = record !== null && mentions(record.text, goal.resource);
    const named = action.pathname.split("/").some((p) => { try { return mentions(decodeURIComponent(p), goal.resource); } catch { return false; } });
    const review = record === null && (named || snap.headings.some((h) => mentions(h, goal.resource)));
    // A service often does not name itself, so a single cancel button is left to the user.
    const only = goal.operation === "CANCEL_SUBSCRIPTION" && snap.controls.filter((x) => (x.kind === "button" || x.kind === "submit") && MATCH.CANCEL_SUBSCRIPTION?.test(x.label)).length === 1;
    if (!inRecord && !review) return (record !== null && !only ? wrong : l3)("The item next to this button is not the requested one");
    if (inRecord && snap.records.filter((r) => mentions(r.text, goal.resource) && snap.controls.some((x) => x.recordRef === r.ref && x.kind === "submit")).length > 1) {
      return l3("More than one entry matches the requested item");
    }
    if (inRecord && record.heading !== "" && /\b[A-Z]{2,5}[- ]?\d{3,4}\b/.test(record.heading) && !mentions(record.heading, goal.resource)) {
      return wrong("The entry is headed by a different item");
    }
    if (!c.form.fieldNames.some((f) => ITEM_FIELD.test(f)) && !mentions(action.pathname, goal.resource)) return l3("The form does not say which item it changes");
  }
  if (SENDS_FORM.has(goal.operation) && record !== null && !mentions(record.text, goal.resource) &&
    snap.controls.some((x) => x.ref !== c.ref && x.recordRef !== null && x.recordRef !== c.recordRef && x.label === c.label)) {
    return wrong("This button belongs to one entry in a list, not to the form");
  }
  const adapter = adapters.find((a) => a.origin === action.origin && a.covers(goal, c, snap));
  return adapter ? { evidence: "L1", record, why: adapter.id, mismatch: false } : { evidence: "L2", record, why: "Item, form address and fields agree", mismatch: false };
}

// ---- facts from records

const NOT_LEFT = /\b(total|taken|filled|capacity|registered)\b/i;
/** What one "label: value" pair says. undefined: nothing. null: something that cannot be read. */
function factOf(k: string, v: string): readonly [string, boolean | null] | undefined {
  if (/\bprereq/i.test(k)) return ["prerequisite", /\b(not met|missing|unmet|incomplete)\b/i.test(v) ? false : /^\W*(none|nil|-|met|completed|satisfied|n\/a)\b|^\W*$/i.test(v) ? true : null];
  if (/\bclash|conflict|overlap/i.test(k) || /\b(clash|conflict|overlap)/i.test(v)) return ["noClash", /^\W*(no|none|nil|not|free|clear|ok)\b|\b(does not|doesn't|without)\b|^\W*$/i.test(v) ? true : /\byes\b|\bwith\b|\b(clash|conflict|overlap)/i.test(v) ? false : null];
  if (/\b(seats?|places|spots|vacanc\w*|availab\w*|remaining)\b/i.test(k) && !NOT_LEFT.test(k)) {
    const n = /^\s*(\d+)/.exec(v);
    return ["seats", /\b(full|none|closed)\b/i.test(v) ? false : n ? Number(n[1]) > 0 : /\bno\b/i.test(v) ? false : /\b(open|yes|available)\b/i.test(v) ? true : null];
  }
  if (/^\W*(status|state)\W*$/i.test(k) && /^\W*(full|closed)\W*$/i.test(v)) return ["seats", false];
  return undefined;
}

/** True if this whole page is about the item, judged by its address, title and first heading. */
export function pageAbout(snap: Snapshot, resource: string): boolean {
  let path = "";
  try { path = decodeURIComponent(new URL(snap.url).pathname); } catch { /* the title and heading still count */ }
  return [path, snap.title, snap.headings[0] ?? ""].some((s) => mentions(s, resource));
}

export function prerequisites(goal: Goal, snap: Snapshot, record: RecordInfo | null): Record<string, boolean | null> {
  if (goal.operation !== "REGISTER_COURSE") return {};
  const facts: Record<string, boolean | null> = {};
  const add = (f: readonly [string, boolean | null] | undefined): void => { if (f && facts[f[0]] !== false) facts[f[0]] = f[1]; };
  const rec = record ?? snap.records.find((r) => mentions(r.text, goal.resource)) ?? null;
  for (const [k, v] of Object.entries(rec?.cells ?? {})) add(factOf(k, v));
  if (pageAbout(snap, goal.resource)) {
    for (const l of snap.lines ?? []) {
      const at = l.indexOf(": "), f = at > 0 ? factOf(l.slice(0, at), l.slice(at + 2)) : undefined;
      if (f && f[1] !== null) add(f);
      // A warning such as "This elective clashes with CS136."
      else if (/\b(this|it|you\w*)\b[^.]*\b(clash|conflict|overlap)(s|es)?\b/i.test(l) && !NOT_YET.test(l)) add(["noClash", false]);
    }
  }
  return facts;
}

const APPLIED: Readonly<Partial<Record<Operation, RegExp>>> = {
  REGISTER_COURSE: /\b(registered|enrolled)\b/i, DROP_COURSE: /\b(dropped|withdrawn|not registered|not enrolled)\b/i,
  PAY_FEE: /\b(paid|payment (received|successful))\b/i, UPDATE_PROFILE: /\b(updated|saved)\b/i,
  SELECT_ITEM: /\b(added|in (your )?(cart|bag|basket)|selected)\b/i,
};
const FORM_DONE = /\b(submitted|received|thank you|thanks for|booked|confirmed|registration (is )?complete|successfully sent|has been sent)\b/i;
const FAILED = /\b(failed|error|could not|cannot|can't|unable|declined|rejected|not (submitted|saved|registered|enrolled|complete)|invalid|is required)\b/i;

/** Results of the tasks that use other words than an ordinary form. */
const SENT: Readonly<Partial<Record<Operation, RegExp>>> = {
  SEND_EMAIL: /\b(e-?mail|mail|message)( has been| was| is)?( successfully)? sent\b|\bsuccessfully sent\b/i,
  CREATE_EVENT: /\b(event|meeting|invitations?|invites?)\b[^.]*\b(created|saved|scheduled|added|sent|booked|confirmed)\b/i,
  OPEN_TICKET: /\b(ticket|complaint|grievance|request|case)\b[^.]*\b(created|raised|registered|logged|lodged|opened|submitted|received)\b/i,
};
const CANCELLED = /\b(cancell?ed|unsubscribed|cancell?ation (is |has been |was )?(confirmed|complete|successful)|auto-?renew(al)? (is |has been |was )?(turned )?off)\b/i;
const THIS_PLAN = /\b(your|the|this) (subscription|membership|plan|(free )?trial|auto-?renew(al)?)\b|\bunsubscribed\b/i;

export type Outcome = { readonly state: "APPLIED" | "NOT_APPLIED" | "UNCLEAR"; readonly evidence: readonly string[] };

/** Words that turn "registered" into a failure, a condition or a future event. */
const NOT_YET = /\b(not|never|no|cannot|can't|couldn't|wasn't|isn't|haven't|hasn't|won't|unable|fail\w*|will|shall|may|might|must|should|to be|pending|wait-?list\w*|if|once|when|unless|until|before|after)\b/i;

interface Unit { readonly text: string; readonly parts: readonly string[] }
const sentences = (s: string): string[] => s.split(/(?<=[.!?])\s+/);
/** Text of a page with the parts that are judged separately: table cells or sentences. */
const units = (s: Snapshot): Unit[] => [
  ...s.records.map((r) => { const cells = Object.values(r.cells); return { text: r.text, parts: cells.length > 0 ? cells : sentences(r.text) }; }),
  ...[...s.headings, ...s.texts].map((t) => ({ text: t, parts: sentences(t) })),
];
const says = (u: Unit, re: RegExp): boolean => u.parts.some((p) => re.test(p) && !NOT_YET.test(p));

/**
 * Reads the result from fresh page state. A message that was already visible
 * before the action proves nothing, so it is ignored.
 */
export function verifyOutcome(goal: Goal, before: Snapshot | null, after: Snapshot): Outcome {
  if (PAYMENT_OPERATIONS.has(goal.operation)) return after.signals.payment ? { state: "APPLIED", evidence: [after.url] } : { state: "UNCLEAR", evidence: [] };
  const old = new Set(before ? units(before).map((u) => u.text) : []);
  const fresh = units(after).filter((u) => !old.has(u.text));
  if (SENDS_FORM.has(goal.operation)) {
    const done = SENT[goal.operation] ?? FORM_DONE;
    const good = fresh.filter((u) => says(u, done) && !FAILED.test(u.text)).map((u) => u.text);
    const bad = fresh.filter((u) => FAILED.test(u.text)).map((u) => u.text);
    if (good.length > 0 && bad.length === 0) return { state: "APPLIED", evidence: good.slice(0, 3) };
    if (bad.length > 0 && good.length === 0) return { state: "NOT_APPLIED", evidence: bad.slice(0, 3) };
    return { state: "UNCLEAR", evidence: [] };
  }
  const cancels = goal.operation === "CANCEL_SUBSCRIPTION";
  const re = cancels ? CANCELLED : APPLIED[goal.operation];
  // "Your subscription is cancelled" counts only as a new message, never as old page text.
  const about = (before ? fresh : units(after)).filter((u) => (goal.operation === "UPDATE_PROFILE" && before !== null) || mentions(u.text, goal.resource) || (cancels && before !== null && THIS_PLAN.test(u.text)));
  // Structured records outrank messages: a banner can claim anything.
  const recs = after.records.filter((r) => mentions(r.text, goal.resource));
  const dropped = goal.operation === "DROP_COURSE";
  const good = re ? about.filter((u) => says(u, re) || (dropped && u.parts.some((p) => /^\W*not (registered|enrolled)\W*$/i.test(p)))).map((u) => u.text) : [];
  const bad = about.map((u) => u.text).filter((t) => FAILED.test(t) && !good.includes(t));
  const stillActive = cancels && recs.some((r) => /\b(active|renews)\b/i.test(r.text) && !CANCELLED.test(r.text));
  const recSaysNo = stillActive || recs.length > 0 && !dropped && recs.every((r) => /\b(not registered|not enrolled|unpaid|not paid)\b/i.test(r.text));
  if (good.length > 0 && bad.length === 0 && !recSaysNo) return { state: "APPLIED", evidence: good.slice(0, 3) };
  if (bad.length > 0 && good.length === 0) return { state: "NOT_APPLIED", evidence: bad.slice(0, 3) };
  return { state: "UNCLEAR", evidence: [] };
}
