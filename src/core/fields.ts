import { isForbiddenField } from "./effects.js";
import { digest } from "./fingerprint.js";
import { detect } from "./injection.js";
import { redact } from "./redact.js";
import { clip } from "./text.js";
import { PAYMENT_OPERATIONS, SENDS_FORM, type ControlInfo, type Goal, type Operation, type Snapshot } from "./types.js";

/** Tasks that can span several pages of fields. */
export const FORM_OPERATIONS: ReadonlySet<Operation> = new Set<Operation>([...SENDS_FORM, ...PAYMENT_OPERATIONS]);

const NEXT = /^\W*(save (and|&) )?(next|continue)\b|^\W*proceed( to (the )?next\b.*)?\W*$/i;
const NOT_NEXT = /\b(check ?out|pay|payment|order|submit|confirm|book|finish|buy|purchase)\b/i;
/** A button that says it only moves to the next page of a form. The label can lie, so this grants nothing. */
export const isNext = (c: ControlInfo): boolean => (c.kind === "submit" || c.kind === "button") && NEXT.test(c.label) && !NOT_NEXT.test(c.label);

const COMMON: readonly (readonly [RegExp, string])[] = [
  [/^(e-?mail|e-?mail id)$/, "email"], [/^(phone|mobile|telephone|whatsapp|contact|mobile phone)$/, "phone"], [/^(pin ?code|postal code|post ?code|zip|zip code)$/, "pinCode"],
  [/^(name|full name|complete name)$/, "fullName"], [/^(date of birth|birth ?date|dob|birthday)$/, "dateOfBirth"], [/^(city|town|city town)$/, "city"], [/^(address|street address|postal address)$/, "address"],
];
const BY_AUTOCOMPLETE: Readonly<Record<string, string>> = {
  name: "fullName", email: "email", tel: "phone", "given-name": "firstName", "family-name": "lastName", "postal-code": "pinCode",
  "street-address": "address", "address-line1": "address", "address-level2": "city", bday: "dateOfBirth",
};

/**
 * Variable name for a field, such as "fullName". The value lives in the vault and
 * the model sees only this name. A label that is unusable or suspicious gives a neutral name.
 */
export function fieldName(c: ControlInfo): string {
  const raw = (c.label || c.name.replace(/[_-]/g, " ")).normalize("NFKC").toLowerCase().replace(/['’]/g, "").replace(/\([^)]*\)/g, " ");
  const plain = raw.replace(/[^\p{L}\p{N}-]+/gu, " ").trim();
  const core = plain.replace(/\b(enter|your|please|the|number|no|address)\b/g, " ").replace(/\s+/g, " ").trim();
  for (const [re, name] of COMMON) if (re.test(plain) || re.test(core)) return name;
  if (!plain) { const known = BY_AUTOCOMPLETE[c.autocomplete.split(/\s+/).at(-1) ?? ""]; if (known) return known; }
  const words = plain.replace(/-/g, " ").replace(/[^a-z0-9 ]/g, "").replace(/\b(enter|your|please|the)\b/g, " ").split(/\s+/).filter(Boolean).slice(0, 5);
  const name = words.map((w, i) => (i ? w.charAt(0).toUpperCase() + w.slice(1) : w)).join("").slice(0, 40);
  const odd = !/^[a-z][a-zA-Z0-9]{1,39}$/.test(name) || detect(c.label).length > 0 || redact(c.label, []) !== c.label.replace(/\s+/g, " ").normalize("NFKC");
  return odd ? `field${digest([c.label, c.name]).slice(0, 8)}` : name;
}

/** The same field has many labels. Within one kind of task they mean the same value. */
const ALIASES: Readonly<Partial<Record<Operation, readonly (readonly [RegExp, string])[]>>> = {
  SEND_EMAIL: [[/^(to|recipients?|send to|e-?mail|(to|recipients?) e-?mail)( address)?$/, "to"], [/^(message|body|text|content|(e-?mail|message) (body|text)|compose e-?mail|write (a |your )?message)$/, "message"], [/^((e-?mail )?subject( line)?)$/, "subject"]],
  CREATE_EVENT: [
    [/^(name|subject|(add |event |meeting )?(title|name))$/, "title"], [/^((start |event |meeting )?(date|day)|when)$/, "date"], [/^((start|event|meeting) time|time|from|starts?( at)?)$/, "time"],
    [/^(end time|until|ends?( at)?)$/, "endTime"], [/^((add |invite )?(guests?|attendees|participants|invitees|people)( e-?mails?)?|invite)$/, "guests"],
  ],
  OPEN_TICKET: [[/^((issue |ticket |complaint )?(subject|title|summary))$/, "subject"], [/^(message|details|((issue|problem|complaint|ticket) )?(description|details)|issue|problem|complaint|describe .*|(what is|whats) (your|the) (issue|problem))$/, "description"]],
  SUBMIT_LEAVE: [
    [/^((leave )?(type|category|kind)( of leave)?|leave)$/, "leaveType"], [/^((leave )?(from|start|begin)\w*( (date|day|on))?|(date|day) from|first day)$/, "fromDate"],
    [/^((leave )?(to|end|until|till)\w*( (date|day|on))?|(date|day) to|last day)$/, "toDate"], [/^((leave )?(reason|purpose|remarks?|note)( for (the )?leave)?)$/, "reason"],
  ],
  PAY_BILL: [[/^((recharge|bill|top ?up|payment) )?amount$/, "amount"], [/^(ca|consumer|service connection) (number|no|id)$/, "consumerNumber"], [/^(customer|subscriber|smart ?card) (number|no|id)$/, "customerId"], [/^(vehicle|car|vehicle registration) (number|no)$/, "vehicleNumber"]],
};
/** Name of a field within a task. */
export function taskFieldName(goal: Goal, c: ControlInfo): string {
  const label = (c.label || c.name.replace(/[_-]/g, " ")).normalize("NFKC").toLowerCase().replace(/['’]/g, "").replace(/\([^)]*\)/g, " ").replace(/\b(enter|please)\b/g, " ").replace(/[^\p{L}\p{N}-]+/gu, " ").trim();
  return ALIASES[goal.operation]?.find(([re]) => re.test(label))?.[1] ?? fieldName(c);
}

export interface FieldInfo {
  readonly name: string;
  readonly label: string;
  readonly kind: "text" | "select";
  /** Input type such as "date", or "". */
  readonly format: string;
  readonly required: boolean;
  readonly options: readonly string[];
}
export interface PageField extends FieldInfo { readonly control: ControlInfo }

/** Page text that may be stored: short, without private data or instructions. Otherwise empty. */
export function safeText(s: string, known: readonly string[]): string {
  const t = s.replace(/\s+/g, " ").normalize("NFKC").trim();
  return t === "" || detect(t).length > 0 || redact(t, known) !== t ? "" : clip(t, 60);
}

const group = (c: ControlInfo): string => (c.form ? `${c.form.method} ${c.form.action}` : "");
const ASIDE = /\b(search|newsletter|subscribe|coupon|promo)\b/i;

/** Fields of the page's main form, or an empty list if the page has no form for this goal. */
export function formFields(goal: Goal, snap: Snapshot): PageField[] {
  if (!FORM_OPERATIONS.has(goal.operation) && goal.operation !== "UPDATE_PROFILE") return [];
  const groups = new Map<string, ControlInfo[]>();
  for (const c of snap.controls) {
    if ((c.kind !== "text" && c.kind !== "select") || isForbiddenField(c) || !c.enabled) continue;
    groups.set(group(c), [...(groups.get(group(c)) ?? []), c]);
  }
  const best = [...groups.values()]
    .filter((g) => !g.some((c) => ASIDE.test(`${c.label} ${c.name}`)) && (g.some((c) => c.required || Object.hasOwn(goal.params, taskFieldName(goal, c))) || (g.length > 1 && goal.operation !== "REACH_PAYMENT")))
    .sort((a, b) => b.length - a.length)[0] ?? [];
  const seen = new Set<string>();
  return best.flatMap((control) => {
    const name = taskFieldName(goal, control);
    // Copies of an email are the user's own choice on the page.
    if (goal.operation === "SEND_EMAIL" && /^b?cc$/i.test(name)) return [];
    // Two fields with one name cannot be told apart, so only the first is filled.
    if (seen.has(name)) return [];
    seen.add(name);
    return [{
      name, label: control.label, kind: control.kind as "text" | "select", format: control.format ?? "", required: control.required, control,
      options: control.options.filter((o) => o !== "" && !/^\W*(choose|select|please)\b|^\W*$/i.test(o)),
    }];
  });
}

/** Required boxes and choices that nobody has set. Only the user may answer these. */
export const openChoices = (snap: Snapshot): ControlInfo[] => snap.controls.filter((c) =>
  (c.kind === "radio" || c.kind === "checkbox") && c.required && c.enabled && !snap.controls.some((x) => x.kind === c.kind && x.name === c.name && x.filled));
