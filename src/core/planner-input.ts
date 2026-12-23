import { type InjectionFlag, QUARANTINE_AT, detect, riskScore, scrub, wrapUntrusted } from "./injection.js";
import { assertClean, redact } from "./redact.js";
import { maskForModel } from "./request-privacy.js";
import { clip, mentions } from "./text.js";
import type { Goal, PrivacyMode, Snapshot } from "./types.js";

/** Untrusted text extracted from a file the user opened. */
export interface AttachmentText {
  readonly name: string;
  readonly text: string;
  readonly trust: "untrusted";
  readonly use: "data_only";
}

/** Optional second detector. It receives text that is already scrubbed and redacted. */
export interface PromptShield {
  readonly name: string;
  isInjection(text: string): Promise<boolean>;
}

export interface SafeView {
  readonly promptSafeView: string;
  readonly injectionFlags: readonly InjectionFlag[];
  readonly riskScore: number;
  readonly quarantined: boolean;
  /** Original notices that were withheld from the model. Local display only. */
  readonly withheld: readonly string[];
  readonly shield: "off" | "clear" | "flagged" | "unavailable";
}

export interface SafeViewOptions {
  readonly mode: PrivacyMode;
  readonly known: readonly string[];
  /** Records that name a goal's item are marked locally, so this works without page text. */
  readonly goals?: readonly Goal[];
  readonly attachments?: readonly AttachmentText[];
  readonly shield?: PromptShield | null;
  /** The page may repeat what the user entered, so record text and page text stay on the device. */
  readonly hideText?: boolean;
  /** Labels that worked here before. They came from a page, so they stay inside the untrusted block. */
  readonly hints?: readonly string[];
  /** Goals that this whole page is about, found locally. */
  readonly about?: readonly string[];
}

const LIMIT = { label: 80, record: 240, text: 300, controls: 120, records: 60, texts: 40, total: 24_000 } as const;
const issued = new WeakSet<SafeView>();

export async function buildSafeView(snap: Snapshot, opt: SafeViewOptions): Promise<SafeView> {
  const flags = new Set<InjectionFlag>();
  const withheld: string[] = [];
  const clean = (s: string, max: number): string => {
    if (s.trim() === "") return "";
    const r = scrub(s);
    r.flags.forEach((f) => flags.add(f));
    withheld.push(...r.withheld);
    return clip(redact(r.text, opt.known).replace(/\s+/g, " ").trim(), max);
  };
  for (const h of snap.hiddenTexts) {
    const f = detect(h);
    if (f.length > 0) { f.forEach((x) => flags.add(x)); flags.add("hidden_text"); withheld.push(h); }
  }
  // Scan everything first, so quarantine also covers text that would not be sent.
  const texts = snap.texts.slice(0, LIMIT.texts).map((t) => clean(t, LIMIT.text));
  snap.texts.slice(LIMIT.texts).forEach((t) => clean(t, 1));
  const files = (opt.attachments ?? []).map((a) => ({ name: clean(a.name, 60), text: clean(a.text, 4000) }));
  const controls = snap.controls.slice(0, LIMIT.controls).map((c) => ({
    ref: c.ref, kind: c.kind, label: clean(c.label, LIMIT.label), enabled: c.enabled && c.reachable,
    ...(c.recordRef ? { in: c.recordRef } : {}),
    ...(c.kind === "text" || c.kind === "select" ? { filled: c.filled, required: c.required } : {}),
    ...(c.kind === "select" ? { options: c.options.slice(0, 15).map((o) => clean(o, 40)) } : {}),
  }));
  const records = snap.records.slice(0, LIMIT.records).map((r) => ({
    ref: r.ref, plain: r.plain === true, text: clean(r.text, LIMIT.record), matches: (opt.goals ?? []).filter((g) => mentions(r.text, g.resource)).map((g) => g.goalId),
  }));
  const headings = snap.headings.slice(0, 10).map((h) => clean(h, LIMIT.label));
  const title = clean(snap.title, LIMIT.label);

  const hints = (opt.hints ?? []).map((h) => clean(h, LIMIT.label)).filter(Boolean);

  let quarantined = riskScore(flags) >= QUARANTINE_AT;
  const render = (withText: boolean): string => {
    const lines = [
      `title: ${title}`, ...headings.map((h) => `heading: ${h}`),
      ...((opt.about ?? []).length > 0 ? [`page matches: ${JSON.stringify(opt.about)}`] : []),
      ...controls.map((c) => `control: ${JSON.stringify(c)}`),
      ...records.map((r) => `record: ${JSON.stringify(quarantined || opt.hideText || r.plain ? { ref: r.ref, matches: r.matches } : { ref: r.ref, text: r.text, matches: r.matches })}`),
      ...(quarantined ? [] : hints.map((h) => `learned next: ${h}`)),
      ...(snap.unsupported.length > 0 ? [`not readable: ${snap.unsupported.join(", ")}`] : []),
      ...(withText ? [...texts.filter(Boolean).map((t) => `text: ${t}`), ...files.map((f) => `file ${f.name}: ${f.text}`)] : []),
    ];
    return wrapUntrusted(clip(lines.join("\n"), LIMIT.total));
  };
  const sendText = (): boolean => opt.mode === "standard" && !quarantined && !opt.hideText;
  let view = render(sendText());

  let shield: SafeView["shield"] = "off";
  if (opt.shield) {
    try {
      assertClean(view, opt.known);
      shield = await opt.shield.isInjection(view) ? "flagged" : "clear";
    } catch { shield = "unavailable"; }
    if (shield === "flagged") {
      flags.add("semantic_injection");
      quarantined = true;
      view = render(false);
    }
  }
  assertClean(view, opt.known);
  const out: SafeView = Object.freeze({
    promptSafeView: view, injectionFlags: [...flags], riskScore: riskScore(flags), quarantined, withheld, shield,
  });
  issued.add(out);
  return out;
}

export interface PlannerInput {
  readonly goals: readonly Goal[];
  readonly doneGoals: readonly string[];
  readonly valueRefs: readonly string[];
  readonly viewId: string;
  readonly page: string;
  readonly controlRefs: ReadonlySet<string>;
  /** Reason codes for the last refused proposals. No page text. */
  readonly feedback: readonly string[];
}

/** An event's title, date and time are all masked. The model has to copy the name, so it gets a short one. */
const SHORT: Readonly<Partial<Record<Goal["operation"], string>>> = { CREATE_EVENT: "calendar event", SUBMIT_LEAVE: "leave application" };

/** The only constructor for planner input. Rejects anything not produced by `buildSafeView`. */
export function plannerInput(view: SafeView, rest: Omit<PlannerInput, "page">, values: Readonly<Record<string, string>> = {}): PlannerInput {
  if (typeof view !== "object" || view === null || !issued.has(view)) throw new TypeError("planner input requires a view from buildSafeView");
  // The request can hold private data too. It is masked here, so no adapter can forget to do it.
  const goals = rest.goals.map((g) => ({ ...g, resource: SHORT[g.operation] ?? maskForModel(g.resource, values), constraints: g.constraints.map((c) => maskForModel(c, values)), params: {} }));
  const feedback = rest.feedback.map((f) => maskForModel(f, values));
  for (const s of [...goals.flatMap((g) => [g.resource, ...g.constraints]), ...feedback, ...rest.valueRefs]) assertClean(s, []);
  return { ...rest, goals, feedback, page: view.promptSafeView };
}
