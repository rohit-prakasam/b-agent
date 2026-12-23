import { answerAbout, answerFromList, answerFromPage, obstacles, pageNamed, safe } from "./answer.js";
import { answerOffers, readOffers, readWish, searchBox } from "./shop.js";
import { isOpenChoice } from "./goals.js";
import type { Planner } from "../llm/adapters.js";
import { ModelError } from "../llm/adapters.js";
import { PROMPT_VERSION } from "../llm/prompt.js";
import type { PageReader, PerformResult } from "../page-reader/index.js";
import { DEFAULT_LIMITS, type Limits } from "./config.js";
import { fieldName, FORM_OPERATIONS, formFields, isNext, openChoices, taskFieldName, type FieldInfo, type PageField } from "./fields.js";
import { draftButton, learnedFields, learnedNext, locate, pathShape, Trace, type Catalog } from "./knowledge.js";
import { bindEvidence, effectOf, labelFits, opensForm, pageAbout, prerequisites, verifyOutcome, type Binding, type SiteAdapter } from "./effects.js";
import { digest } from "./fingerprint.js";
import { Journal, JournalError, type GoalOutcome, type RunRecord } from "./journal.js";
import { buildSafeView, plannerInput, type AttachmentText, type PromptShield, type SafeView } from "./planner-input.js";
import { decide, deniedByProfile } from "./policy.js";
import { InvalidProposal, parseProposal } from "./schema.js";
import { mentions } from "./text.js";
import { isOneTime, PAYMENT_OPERATIONS, SENDS_FORM, type ControlInfo, type Goal, type PrivacyMode, type ProfileName, type Proposal, type RecordInfo, type Snapshot, type Status } from "./types.js";
import { checkUrl } from "./url.js";

/** Page access supplied by each app. Every method may reject if the page is gone. */
/** Longest wait for the next page of a form. */
const PAGE_WAIT_MS = 10_000;

export interface Driver {
  readonly requestInspectable: boolean;
  observe(): Promise<Snapshot>;
  perform(viewId: string, ref: string, action: "click" | "fill" | "enter", value: string | null): Promise<PerformResult>;
  armPress(viewId: string, ref: string): Promise<boolean>;
  pressState(): Promise<ReturnType<PageReader["pressState"]>>;
  disarm(): Promise<void>;
  /** Name of a file that the page's last link saved, or null. Asking clears it. Missing if the app cannot tell. */
  downloaded?(): Promise<string | null>;
}

export interface ActionSummary {
  readonly goal: Goal;
  readonly site: string;
  readonly control: string;
  readonly item: string;
  readonly fields: readonly string[];
  readonly evidence: Binding["evidence"];
  readonly why: string;
  readonly quarantined: boolean;
}

export interface DetailsRequest {
  readonly site: string;
  readonly task: Goal;
  /** True when an earlier task showed the whole form, so everything is asked once. */
  readonly whole: boolean;
  readonly pages: number;
  /** `value` is the saved value, for the local screen only. */
  readonly fields: readonly (FieldInfo & { readonly page: string; readonly value: string })[];
}

/** Everything that needs a person. The host never answers on the user's behalf. */
export interface UserPort {
  status(status: Status, detail: string): void;
  approve(a: ActionSummary, signal: AbortSignal): Promise<boolean>;
  /** The user presses the site's button. "cancel" means they chose not to. */
  press(a: ActionSummary, pressed: Promise<void>, signal: AbortSignal): Promise<"continue" | "cancel">;
  release(site: string, valueNames: readonly string[], signal: AbortSignal): Promise<boolean>;
  /** Values for form fields. Giving them also allows this site to receive them. null stops the task. */
  details(r: DetailsRequest, signal: AbortSignal): Promise<Readonly<Record<string, string>> | null>;
  /** Sign-in, one-time code, CAPTCHA or missing details. Resolves when the user continues. */
  takeOver(reason: "NEEDS_LOGIN" | "NEEDS_OTP" | "NEEDS_CAPTCHA" | "NEEDS_DETAILS", detail: string, signal: AbortSignal): Promise<boolean>;
  notices(texts: readonly string[]): void;
}

export interface EngineDeps {
  readonly journal: Journal;
  readonly driver: Driver;
  readonly planner: Planner;
  readonly user: UserPort;
  readonly profileValues: Readonly<Record<string, string>>;
  readonly profile: ProfileName;
  readonly privacyMode: PrivacyMode;
  readonly limits?: Partial<Limits>;
  readonly adapters?: readonly SiteAdapter[];
  readonly shield?: PromptShield | null;
  readonly attachments?: () => readonly AttachmentText[];
  /** Origins exempt from public-address rules, such as the local demo portal. */
  readonly exemptOrigins?: readonly string[];
  readonly now?: () => number;
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly newId?: () => string;
}

export class Stopped extends Error { constructor(readonly reason: string) { super(reason); } }

const realSleep = (ms: number, signal: AbortSignal): Promise<void> => new Promise((ok, no) => {
  const t = setTimeout(() => { signal.removeEventListener("abort", stop); ok(); }, ms);
  const stop = (): void => { clearTimeout(t); no(new Stopped("STOPPED")); };
  if (signal.aborted) stop(); else signal.addEventListener("abort", stop, { once: true });
});

export const effectKey = (origin: string, goal: Goal): string => digest([origin, goal.operation, goal.resource.toUpperCase().replace(/[^\p{L}\p{N}]/gu, "")]);

export function newRun(input: {
  runId: string; goals: readonly Goal[]; startUrl: string; origins: readonly string[]; profile: ProfileName; privacyMode: PrivacyMode; planner: string; now: number; hostRef?: string | null;
}): RunRecord {
  return {
    runId: input.runId, createdAt: input.now, profile: input.profile, privacyMode: input.privacyMode, origins: input.origins, startUrl: input.startUrl,
    goals: input.goals, outcomes: {}, status: "RUNNING", steps: 0, tokens: 0, activeMs: 0, hostRef: input.hostRef ?? null,
    versions: { core: "0.5.1", prompt: PROMPT_VERSION, planner: input.planner },
  };
}

/** Tasks where a link with the task's own words can lead to a page that asks for confirmation. */
const LEADS: ReadonlySet<Goal["operation"]> = new Set<Goal["operation"]>(["REGISTER_COURSE", "DROP_COURSE", "PAY_FEE", "SUBMIT_LEAVE", "UPDATE_PROFILE", "READ", "DOWNLOAD"]);
const CODES = /\b[A-Z]{2,5}[- ]?\d{3,4}[A-Z]?\b/gi;
const codesIn = (s: string): string[] => [...new Set((s.match(CODES) ?? []).map((c) => c.toUpperCase().replace(/[- ]/g, "")))];
const pageOf = (u: string): string => { try { const x = new URL(u); return `${x.origin}${x.pathname}${x.search}`; } catch { return ""; } };
/** The one listed choice that means the user's word: "casual" for "Casual leave (CL)". */
function optionFor(options: readonly string[], value: string): string {
  const plain = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const same = options.filter((o) => plain(o) === plain(value));
  const want = /^(sick|medical)$/i.test(value) ? ["sick", "medical"] : [plain(value)];
  const part = options.filter((o) => want.some((w) => w !== "" && ` ${plain(o)} `.includes(` ${w} `)));
  return same[0] ?? (part.length === 1 ? part[0] as string : value);
}
/** What was learned while looking for an item that fits an open request, such as "any elective without a clash". */
interface Search { list: string; trying: string; readonly seen: Set<string>; readonly why: string[] }

/** Which saved detail a field asks for. Used to stop a value going into the wrong field. */
/** One-time values and the labels they may go into. */
const TASK_KINDS: Readonly<Record<string, RegExp>> = {
  to: /\b(to|recipients?|e-?mails?)\b/i, guests: /\b(guests?|attendees|participants|invit\w*|people)\b/i, message: /\b(message|body|text|content|compose|e-?mail)\b/i, subject: /\b(subject|title|summary)\b/i,
  description: /\b(descri\w+|details?|message|issue|problem|complaint)\b/i, amount: /\bamount\b/i,
};
const FIELD_KINDS: readonly (readonly [RegExp, RegExp])[] = [
  [/e-?mail/i, /e-?mail/i], [/phone|mobile|tel\b|whatsapp/i, /phone|mobile|tel/i], [/pin ?code|postal|zip/i, /pin|postal|zip/i],
  [/\baddress|street/i, /address|street/i], [/\bcity|town/i, /city|town/i], [/birth|\bdob\b/i, /birth|dob/i],
];
export function valueFits(name: string, c: ControlInfo): boolean {
  const field = `${c.label} ${c.name.replace(/[_-]/g, " ")} ${c.autocomplete}`;
  if (Object.hasOwn(TASK_KINDS, name)) return (TASK_KINDS[name] as RegExp).test(field);
  const words = name.replace(/([A-Z])/g, " $1");
  for (const [f, v] of FIELD_KINDS) if (f.test(field) || v.test(words)) return f.test(field) && v.test(words);
  return true;
}

export class Engine {
  private readonly limits: Limits;
  private readonly now: () => number;
  private readonly sleep: NonNullable<EngineDeps["sleep"]>;
  private readonly newId: () => string;
  private readonly released = new Set<string>();
  /** Saved details plus those entered during the task. */
  private readonly values: Record<string, string>;
  /** One-time answers given in this task, as "goal name". */
  private readonly oneTime = new Set<string>();
  /** Facts about a goal's item from every page that showed them. */
  private readonly facts = new Map<string, Record<string, boolean | null>>();
  private readonly searches = new Map<string, Search>();
  private catalogs = new Map<string, Catalog>();
  /** Goals whose whole form the user confirmed at the start. */
  private readonly confirmed = new Set<string>();
  private trace = new Trace();
  private traced = "";

  constructor(private readonly d: EngineDeps) {
    this.limits = { ...DEFAULT_LIMITS, ...d.limits };
    this.now = d.now ?? Date.now;
    this.values = { ...d.profileValues };
    this.sleep = d.sleep ?? realSleep;
    this.newId = d.newId ?? (() => globalThis.crypto.randomUUID());
  }

  /** Runs or resumes. Any approval from before the call is void. */
  async run(runId: string, signal: AbortSignal): Promise<RunRecord> {
    const { journal, user } = this.d;
    let run = await journal.getRun(runId);
    if (!run) throw new Error("run not found");
    await journal.voidUnused(runId);
    try {
      if (run.steps === 0) await journal.log(runId, "start_run", { goals: run.goals.length, planner: run.versions["planner"] ?? "" });
      run = await this.recover(run, signal);
      await this.askWholeForms(run, signal);
      run = await this.loop(run, signal);
      const all = run.goals.map((g) => run!.outcomes[g.goalId]?.status ?? "NOT_DONE");
      const status: Status = all.includes("UNKNOWN") ? "UNKNOWN" : all.includes("NOT_DONE") ? "NOT_DONE" : all.includes("AT_PAYMENT") ? "AT_PAYMENT" : "DONE";
      run = await journal.updateRun(runId, { status });
      await journal.log(runId, "finished", { status });
      user.status(status, "");
      return run;
    } catch (e) {
      await this.d.driver.disarm().catch(() => undefined);
      await journal.voidUnused(runId);
      const reason = signal.aborted ? "STOPPED" : e instanceof Stopped ? e.reason : e instanceof ModelError ? `MODEL_${e.code}` : "INTERNAL_ERROR";
      const open = (await journal.unresolved({ runId })).length > 0;
      run = await journal.updateRun(runId, { status: open ? "UNKNOWN" : "NOT_DONE" });
      await journal.log(runId, "stopped", { reason });
      user.status(run.status, reason);
      return run;
    }
  }

  private async outcome(run: RunRecord, goalId: string, o: GoalOutcome): Promise<RunRecord> {
    await this.d.journal.log(run.runId, "goal", { goalId, status: o.status, reason: o.reason });
    const cur = await this.d.journal.getRun(run.runId);
    const next = await this.d.journal.updateRun(run.runId, { outcomes: { ...cur?.outcomes, [goalId]: o } });
    const goal = run.goals.find((g) => g.goalId === goalId);
    if (goal && this.traced === goalId && (o.status === "DONE" || o.status === "AT_PAYMENT") && o.reason !== "ALREADY_DONE") {
      const found = this.trace.build(goal, run.origins[0] ?? "", o.status, o.reason, this.known(run));
      if (found) {
        const c = await this.d.journal.knowledge.learn(goal, found, this.newId);
        await this.d.journal.log(run.runId, "learned", { pages: c.workflow.length, fields: learnedFields(c).length, version: c.version });
      }
    }
    if (this.traced === goalId) this.traced = "";
    return next;
  }

  /** Every private value with the name that the model may use for it. */
  private named(run: RunRecord): Record<string, string> {
    return Object.fromEntries([...run.goals.flatMap((g) => Object.entries(g.params).map(([k, v]) => [`goal.${k}`, v] as const)), ...Object.entries(this.values).map(([k, v]) => [`profile.${k}`, v] as const)].filter(([, v]) => v));
  }

  /** A saved or typed value this goal may use. A one-time answer from another task stays unused. */
  private value(goal: Goal, name: string): string {
    if (isOneTime(goal.operation, name) && !this.oneTime.has(`${goal.goalId} ${name}`)) return "";
    return Object.hasOwn(this.values, name) ? this.values[name] ?? "" : "";
  }

  private known(run: RunRecord): string[] { return [...Object.values(this.values), ...run.goals.flatMap((g) => Object.values(g.params))].filter(Boolean); }

  /** From the second task on, the form is known, so every value is asked for before the first page. */
  private async askWholeForms(run: RunRecord, signal: AbortSignal): Promise<void> {
    const origin = run.origins[0] ?? "";
    for (const goal of run.goals) {
      if (run.outcomes[goal.goalId]) continue;
      const cat = await this.d.journal.knowledge.recall(origin, goal);
      if (!cat) continue;
      this.catalogs.set(goal.goalId, cat);
      const fields = learnedFields(cat).filter((f) => !Object.hasOwn(goal.params, f.name));
      if (fields.length === 0 || !FORM_OPERATIONS.has(goal.operation)) continue;
      await this.askDetails(run, goal, origin, fields, true, cat.form.length, signal);
      this.confirmed.add(goal.goalId);
    }
  }

  private async askDetails(run: RunRecord, goal: Goal, origin: string, fields: readonly (FieldInfo & { page: string })[], whole: boolean, pages: number, signal: AbortSignal): Promise<void> {
    const { journal, user } = this.d;
    await journal.updateRun(run.runId, { status: "NEEDS_DETAILS" });
    user.status("NEEDS_DETAILS", "");
    const plain = fields.map((f) => ({ name: f.name, label: f.label, kind: f.kind, format: f.format, required: f.required, options: f.options, page: f.page, value: this.value(goal, f.name) }));
    const got = await user.details({ site: origin, task: goal, whole, pages, fields: plain }, signal);
    if (!got) throw new Stopped("USER_STOPPED");
    for (const f of plain) {
      const v = (got[f.name] ?? "").trim();
      if (v) { this.values[f.name] = v; this.oneTime.add(`${goal.goalId} ${f.name}`); this.released.add(`${origin} profile.${f.name}`); }
    }
    await journal.log(run.runId, "details", { whole, names: plain.map((f) => f.name).join(","), value: null });
  }

  /** After a restart, look first. An action that may have been sent is never sent again. */
  private async recover(run: RunRecord, signal: AbortSignal): Promise<RunRecord> {
    for (const op of await this.d.journal.unresolved({ runId: run.runId })) {
      const goal = run.goals.find((g) => g.goalId === op.goalId);
      if (!goal) continue;
      run = await this.settle(run, goal, op.operationId, null, signal);
    }
    return run;
  }

  private async observe(run: RunRecord): Promise<Snapshot> {
    const snap = await this.d.driver.observe();
    const ok = checkUrl(snap.url, { approved: run.origins, exempt: this.d.exemptOrigins ?? [] });
    if (!ok.ok) throw new Stopped("LEFT_APPROVED_SITE");
    return snap;
  }

  /**
   * Finds an item for an open request. It only follows links that show something.
   * The item becomes part of the goal, and the user still sees and presses the final button.
   * "model" means that this page is no help, so the planner should go on.
   */
  private async search(run: RunRecord, goal: Goal, snap: Snapshot): Promise<"moved" | "model" | RunRecord> {
    const s = this.searches.get(goal.goalId) ?? { list: "", trying: "", seen: new Set<string>(), why: [] };
    this.searches.set(goal.goalId, s);
    const as = (code: string): Goal => ({ ...goal, resource: code });
    const take = async (code: string): Promise<RunRecord> => {
      await this.d.journal.log(run.runId, "chosen", { item: code });
      return this.d.journal.updateRun(run.runId, { goals: run.goals.map((g) => (g.goalId === goal.goalId ? as(code) : g)) });
    };
    const mustFit = /\b(clash|conflict|overlap|fits?|fitting|suits)/i.test(goal.resource);
    const fits = (f: Record<string, boolean | null>, text: string): string => (f["seats"] === false ? "no seats left" : f["noClash"] === false ? "clashes with the timetable" : f["prerequisite"] === false ? "a prerequisite is missing"
      : mustFit && f["noClash"] !== true ? "the site does not show whether it clashes" : goal.constraints.some((w) => !new RegExp(`\\b${/^(mon|tues|wednes|thurs|fri|satur|sun)days?$/i.test(w) ? w.slice(0, 3) : w}`, "i").test(text)) ? "does not match the request" : "");
    if (s.trying && pageAbout(snap, s.trying)) {
      const code = s.trying, bad = fits(prerequisites(as(code), snap, null), (snap.lines ?? []).join(" "));
      s.trying = "";
      if (bad === "") return take(code);
      s.why.push(`${code}: ${bad}`);
      const back = snap.controls.find((c) => c.kind === "link" && c.href !== null && pageOf(c.href) === s.list && c.enabled && c.reachable);
      if (back) return await this.d.driver.perform(snap.viewId, back.ref, "click", null) === "done" ? "moved" : "model";
      return "model";
    }
    const rows = new Map<string, ControlInfo>();
    for (const c of snap.controls) {
      if (c.kind !== "link" || !c.href || !c.enabled || pageOf(c.href) === pageOf(snap.url)) continue;
      const row = snap.records.find((r) => r.ref === c.recordRef);
      const code = [new URL(c.href).pathname, c.label, row?.heading ?? "", row?.text ?? ""].map(codesIn).find((x) => x.length > 0)?.[0];
      if (code && !rows.has(code) && effectOf(c, as(code)) === "none") rows.set(code, c);
    }
    if (rows.size === 0) return "model";
    s.list = pageOf(snap.url);
    for (const [code, link] of rows) {
      if (s.seen.has(code)) continue;
      s.seen.add(code);
      if (prerequisites(as(code), { ...snap, lines: [] }, null)["seats"] === false) { s.why.push(`${code}: no seats left`); continue; }
      s.trying = code;
      await this.d.journal.log(run.runId, "click", { target: "link" });
      if (await this.d.driver.perform(snap.viewId, link.ref, "click", null) === "done") return "moved";
      s.seen.delete(code); s.trying = "";
      return "model";
    }
    return this.outcome(run, goal.goalId, { status: "NOT_DONE", reason: s.why.length > 0 ? "PREREQUISITE_FAILED" : "NOT_FOUND", evidence: s.why });
  }

  private async loop(run: RunRecord, signal: AbortSignal): Promise<RunRecord> {
    const { journal, user, planner, driver } = this.d;
    const goals = new Map(run.goals.map((g) => [g.goalId, g]));
    const started = this.now();
    const spent = run.activeMs;
    let waited = 0;
    /** Time spent waiting for the user does not count against the task. */
    const waiting = async <T>(p: Promise<T>): Promise<T> => { const t = this.now(); try { return await p; } finally { waited += this.now() - t; } };
    let feedback: string[] = [];
    let feedbackView = "";
    let refreshes = 0;
    let badOutput = 0;
    let turns = 0;
    let lastPath = "";
    let entered = false;
    let moved = true;
    const asked = new Set<string>();
    const refusedValue = new Set<string>();
    const choicesShown = new Set<string>();
    const passed = new Set<string>();
    /** Fields that already hold what the user stated, although the page had filled them in before. */
    const stated = new Set<string>();
    const visits = new Map<string, number>();
    /** Goals whose words were typed into the site's search box, with the number of looks at the results. */
    const searched = new Map<string, number>();
    let opener = false;

    for (;;) {
      if (++turns > this.limits.steps * 8) throw new Stopped("STEP_LIMIT");
      if (signal.aborted) throw new Stopped("STOPPED");
      const cur = await journal.getRun(run.runId);
      if (!cur) throw new Stopped("RUN_DELETED");
      run = cur;
      // Stop goals whose dependency did not finish. Independent goals continue.
      for (const g of run.goals) {
        const bad = g.dependsOn.find((d) => run.outcomes[d] && run.outcomes[d]?.status !== "DONE");
        if (bad && !run.outcomes[g.goalId]) run = await this.outcome(run, g.goalId, { status: "NOT_DONE", reason: "DEPENDENCY_FAILED", evidence: [] });
        if (!run.outcomes[g.goalId] && deniedByProfile(run.profile, g)) run = await this.outcome(run, g.goalId, { status: "NOT_DONE", reason: "PROFILE_DENIED", evidence: [] });
      }
      const open = run.goals.filter((g) => !run.outcomes[g.goalId]);
      if (open.length === 0) return run;

      const activeMs = spent + this.now() - started - waited;
      if (run.steps >= this.limits.steps) throw new Stopped("STEP_LIMIT");
      if (activeMs > this.limits.activeMs) throw new Stopped("TIME_LIMIT");
      if (run.tokens >= this.limits.modelTokens) throw new Stopped("TOKEN_LIMIT");
      run = await journal.updateRun(run.runId, { activeMs, status: "RUNNING" });
      user.status("RUNNING", "");

      const snap = await this.observe(run);
      const need = snap.signals.captcha ? "NEEDS_CAPTCHA" as const : snap.signals.otp ? "NEEDS_OTP" as const : snap.signals.login ? "NEEDS_LOGIN" as const : null;
      if (need) {
        await journal.updateRun(run.runId, { status: need });
        user.status(need, "");
        if (!await waiting(user.takeOver(need, "", signal))) throw new Stopped("USER_STOPPED");
        await journal.log(run.runId, "user_took_over", { reason: need });
        continue;
      }
      const path = pathShape(snap.url);
      if (path !== lastPath) { lastPath = path; await journal.log(run.runId, "navigate", { url: path }); }
      const atPay = open.find((g) => PAYMENT_OPERATIONS.has(g.operation));
      if (atPay && snap.signals.payment) {
        run = await this.outcome(run, atPay.goalId, { status: "AT_PAYMENT", reason: "PAYMENT_PAGE", evidence: [snap.url] });
        continue;
      }

      const known = this.known(run);
      const first = open.find((g) => g.dependsOn.every((d) => run.outcomes[d])) ?? open[0] as Goal;
      // On the item's own page the answer is already there. A model could only leave it.
      const answer = first.operation === "READ" ? answerFromPage(snap, first.resource) : [];
      if (answer.length > 0) {
        run = await this.outcome(run, first.goalId, { status: "DONE", reason: "FOUND", evidence: answer });
        continue;
      }
      if (isOpenChoice(first)) {
        const r = await this.search(run, first, snap);
        if (typeof r === "object") { run = r; run.goals.forEach((g) => goals.set(g.goalId, g)); continue; }
        if (r === "moved") { await this.changed(run, snap, signal); continue; }
      }
      const words = first.params["search"] ?? "";
      const wish = words !== "" && first.operation === "READ" ? readWish(first.resource) ?? { terms: words, max: null, order: "" as const } : null;
      const looks = searched.get(first.goalId);
      if (wish && looks !== undefined) {
        const found = answerOffers(readOffers(snap, wish), wish);
        // Results often arrive after the page itself.
        if (found.length < 4 && looks < 12) { searched.set(first.goalId, looks + 1); await this.sleep(700, signal); continue; }
        run = await this.outcome(run, first.goalId, found.length > 0 ? { status: "DONE", reason: "FOUND", evidence: found } : { status: "NOT_DONE", reason: "NOT_FOUND", evidence: [] });
        continue;
      }
      if (words !== "" && wish && looks === undefined) {
        const box = searchBox(snap);
        let sameSite = box !== null;
        if (box?.form) { try { sameSite = run.origins.includes(new URL(box.form.action, snap.url).origin); } catch { sameSite = false; } }
        if (box && sameSite) {
          const typed = await driver.perform(snap.viewId, box.ref, "fill", words);
          if (typed === "stale" && ++refreshes <= this.limits.refreshesPerStep) continue;
          if (typed === "done") {
            await journal.log(run.runId, "fill", { target: "search", value: null });
            await this.sleep(300, signal);
            const now = await this.observe(run), again = searchBox(now);
            if (again && await driver.perform(now.viewId, again.ref, "enter", null) === "done") {
              await journal.log(run.runId, "search", {});
              await this.changed(run, now, signal);
            } else throw new Stopped("NO_PROGRESS");
          } else throw new Stopped("NO_PROGRESS");
          searched.set(first.goalId, 0); moved = true;
          continue;
        }
        const icon = opener ? undefined : snap.controls.find((c) => (c.kind === "button" || c.kind === "link") && /^\W*(open )?search\W*$/i.test(c.label) && c.enabled && c.reachable && !c.form);
        if (icon) { opener = true; await driver.perform(snap.viewId, icon.ref, "click", null); await this.sleep(700, signal); continue; }
      }
      const visit = `${first.goalId} ${pageOf(snap.url)}`;
      if (moved) { moved = false; visits.set(visit, (visits.get(visit) ?? 0) + 1); }
      // The planner came back to a page that already has the answer.
      const topic = first.operation === "READ" || (first.operation === "DOWNLOAD" && snap.controls.some((c) => c.kind === "link" && labelFits(first, c))) ? answerAbout(snap, first.resource) : [];
      if (first.operation === "READ" && topic.length > 0 && (visits.get(visit) ?? 0) > 1) {
        run = await this.outcome(run, first.goalId, { status: "DONE", reason: "FOUND", evidence: topic });
        continue;
      }
      if (first.operation === "DOWNLOAD" && pageNamed(snap, first.resource) && !snap.controls.some((c) => labelFits(first, c) && pageOf(c.href ?? "") !== pageOf(snap.url) && c.recordRef === null) && obstacles(snap).length > 0) {
        run = await this.outcome(run, first.goalId, { status: "NOT_DONE", reason: "PREREQUISITE_FAILED", evidence: obstacles(snap) });
        continue;
      }
      if (first.operation === "REGISTER_COURSE") {
        const item = snap.records.filter((r) => mentions(r.text, first.resource));
        const seen = { ...this.facts.get(first.goalId), ...prerequisites(first, snap, item.length === 1 ? item[0] as RecordInfo : null) };
        this.facts.set(first.goalId, seen);
        if (pageAbout(snap, first.resource) && Object.values(seen).includes(false) && verifyOutcome(first, null, snap).state !== "APPLIED") {
          const said = safe((snap.lines ?? []).filter((l) => /\b(clash|conflict|overlap|seats?|full|vacanc|prereq|status)/i.test(l)), 4);
          run = await this.outcome(run, first.goalId, { status: "NOT_DONE", reason: "PREREQUISITE_FAILED", evidence: said });
          continue;
        }
      }
      const fields = formFields(first, snap);
      const cat = this.catalogs.get(first.goalId) ?? null;
      const page = cat ? locate(cat, snap, fields) : null;
      const view: SafeView = await buildSafeView(snap, { mode: run.privacyMode, known, hideText: entered, hints: cat?.action.filter((a) => a.page === page).map((a) => a.label) ?? [], goals: open, about: topic.length > 0 ? [first.goalId] : [], shield: this.d.shield ?? null, attachments: this.d.attachments?.() ?? [] });
      if (view.withheld.length > 0) {
        user.notices(view.withheld);
        await journal.log(run.runId, "ignore", { count: view.withheld.length, flags: view.injectionFlags.join(",") });
      }
      if (this.traced !== first.goalId) { this.trace = new Trace(); this.traced = first.goalId; }
      // Nothing is learned from a page that tries to instruct the agent.
      if (!view.quarantined) this.trace.see(snap, fields, known);
      if (feedbackView !== snap.viewId) { feedback = []; feedbackView = snap.viewId; }
      const valueRefs = [
        ...Object.keys(this.values).filter((k) => this.value(first, k)).map((k) => `profile.${k}`),
        ...new Set(open.flatMap((g) => Object.keys(g.params).map((k) => `goal.${k}`))),
        // A value that is already in its field is not offered again.
      ].filter((v) => !fields.some((f) => f.control.filled && `goal.${f.name}` === v && stated.has(`${first.goalId} ${path} ${f.name}`)));
      const here = new URL(snap.url).origin;
      const pageKey = `${path} ${snap.headings.join("|")} ${fields.map((f) => f.name).join()}`;
      let local: { proposal: Proposal; field: PageField } | null = null;
      if (!view.quarantined) {
        const has = (f: PageField): boolean => Boolean(first.params[f.name] ?? this.value(first, f.name));
        const key = (f: PageField): string => `${first.goalId} ${path} ${f.name}`;
        // A list always shows some choice. For a leave type that is not the user's answer.
        const preset = (f: PageField): boolean => first.operation === "SUBMIT_LEAVE" && f.kind === "select" && !stated.has(key(f));
        const missing = !FORM_OPERATIONS.has(first.operation) ? [] : fields.filter((f) => (!f.control.filled || preset(f)) && !has(f) && !asked.has(f.name) && (f.required || first.operation !== "REACH_PAYMENT"));
        if (missing.length > 0) {
          missing.forEach((f) => asked.add(f.name));
          await waiting(this.askDetails(run, first, here, missing.map((f) => ({ ...f, page: snap.headings[0] ?? "" })), false, 1, signal));
          continue;
        }
        const todo = fields.find((f) => (!f.control.filled || preset(f) || (Boolean(first.params[f.name]) && !stated.has(key(f)))) && has(f) && f.control.reachable && !feedback.some((x) => x.startsWith(`${f.control.ref} `)));
        if (todo) {
          local = { field: todo, proposal: { goalId: first.goalId, step: todo.kind === "select" ? "choose" : "fill", operation: first.operation, resource: first.resource, controlRef: todo.control.ref, valueRef: `${first.params[todo.name] ? "goal" : "profile"}.${todo.name}`, evidenceRefs: [], viewId: snap.viewId } };
        } else if (FORM_OPERATIONS.has(first.operation) && fields.length > 0 || openChoices(snap).length > 0 && FORM_OPERATIONS.has(first.operation)) {
          const again = passed.has(pageKey);
          if ((openChoices(snap).length > 0 || again) && !choicesShown.has(pageKey)) {
            // Required boxes, or a page that did not accept the answers. The user corrects it on the page.
            choicesShown.add(pageKey);
            await journal.updateRun(run.runId, { status: "NEEDS_DETAILS" });
            user.status("NEEDS_DETAILS", "");
            if (!await waiting(user.takeOver("NEEDS_DETAILS", "", signal))) throw new Stopped("USER_STOPPED");
            await journal.log(run.runId, "user_took_over", { reason: "NEEDS_DETAILS" });
            continue;
          }
          const next = cat && page && this.confirmed.has(first.goalId) && !again ? learnedNext(cat, page, snap) : null;
          if (next && run.origins.includes(new URL(next.form?.action ?? "").origin)) {
            passed.add(pageKey);
            this.trace.did(next, "next", "agent", known);
            await journal.log(run.runId, "click", { target: "next", reason: "SAME_AS_LEARNED" });
            const r = await driver.perform(snap.viewId, next.ref, "click", null);
            if (r === "done") { entered = true; await this.changed(run, snap, signal); } else passed.delete(pageKey);
            if (r === "stale" && ++refreshes > this.limits.refreshesPerStep) throw new Stopped("PAGE_KEEPS_CHANGING");
            if (r === "blocked" || r === "no_effect") this.confirmed.delete(first.goalId);
            continue;
          }
        }
      }
      if (!local) run = await journal.updateRun(run.runId, { steps: run.steps + 1 });
      const refs = new Set(snap.controls.map((c) => c.ref));
      const input = plannerInput(view, { goals: run.goals, doneGoals: Object.keys(run.outcomes), valueRefs, viewId: snap.viewId, controlRefs: refs, feedback }, this.named(run));

      let proposal: Proposal;
      try {
        if (local) proposal = local.proposal;
        else {
          const reply = await planner.propose(input, signal);
          run = await journal.updateRun(run.runId, { tokens: run.tokens + reply.tokens });
          proposal = parseProposal(reply.output, refs);
          // The model copies the masked task text. Policy compares the real one.
          const shown = input.goals.find((g) => g.goalId === proposal.goalId), real = goals.get(proposal.goalId);
          // Small copying differences are fine: goal id and operation still have to match exactly.
          const same = (a: string, b: string): boolean => a.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "") === b.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
          if (shown && real && same(proposal.resource, shown.resource)) proposal = { ...proposal, resource: real.resource };
        }
        badOutput = 0;
      } catch (e) {
        if (!(e instanceof InvalidProposal || (e instanceof ModelError && e.code === "BAD_OUTPUT"))) throw e;
        if (++badOutput > this.limits.invalidOutputRetries) throw new Stopped("MODEL_BAD_OUTPUT");
        feedback.push(e instanceof InvalidProposal ? e.detail : "not valid JSON");
        continue;
      }

      const goal = goals.get(proposal.goalId);
      if (!goal || run.outcomes[goal.goalId]) { feedback.push("goal is unknown or already closed"); if (feedback.length > 6) throw new Stopped("NO_PROGRESS"); continue; }

      if (proposal.step === "finish") {
        run = await this.finish(run, goal, proposal, snap);
        continue;
      }
      const control = snap.controls.find((c) => c.ref === proposal.controlRef) as ControlInfo;
      if (control.kind === "link" && control.href && pageOf(control.href) === pageOf(snap.url)) {
        feedback.push(`${control.ref} is the page that is already open`);
        if (feedback.length > 8) throw new Stopped("NO_PROGRESS");
        continue;
      }
      const leads = control.kind === "link" && LEADS.has(goal.operation) && /^https?:/i.test(control.href ?? "");
      if (leads && proposal.step === "act") proposal = { ...proposal, step: "open" };
      // A planner may call "Next" the final action. It is not, so the result must not be judged by it.
      if (proposal.step === "act" && FORM_OPERATIONS.has(goal.operation) && (isNext(control) || opensForm(goal, control, fields.length > 0))) proposal = { ...proposal, step: "open" };
      // A filled form is finished with its own button. A link would leave the page and lose the answers.
      if (control.kind === "link" && entered && FORM_OPERATIONS.has(goal.operation) && fields.length > 0 && fields.every((f) => f.control.filled) &&
        snap.controls.some((c) => (c.kind === "submit" || c.kind === "button") && c.enabled && c.reachable && c.form && (isNext(c) || effectOf(c, goal) === "consequential"))) {
        feedback.push(`${control.ref} would leave the filled form, press the form's button`);
        if (feedback.length > 8) throw new Stopped("NO_PROGRESS");
        continue;
      }
      const isField = control.kind === "text" || control.kind === "select";
      if (isField && control.filled && stated.has(`${goal.goalId} ${path} ${taskFieldName(goal, control)}`)) {
        feedback.push(`${control.ref} already holds this value`);
        if (feedback.length > 8) throw new Stopped("NO_PROGRESS");
        continue;
      }
      const plainValue = this.resolve(goal, proposal.valueRef);
      const value = plainValue !== null && control.kind === "select" ? optionFor(control.options, plainValue) : plainValue;
      let effect = !view.quarantined && draftButton(this.d.adapters ?? [], control, snap) ? "reversible" as const : opensForm(goal, control, fields.length > 0) ? "unknown" as const : effectOf(control, goal);
      if (leads && (effect === "consequential" || effect === "unknown") && labelFits(goal, control)) {
        const other = codesIn(`${new URL(control.href as string).pathname} ${snap.records.find((r) => r.ref === control.recordRef)?.text ?? ""}`);
        effect = other.length > 0 && !other.some((x) => mentions(x, goal.resource)) ? "forbidden" : "unknown";
        if ((await journal.unresolved({ effectKey: effectKey(new URL(snap.url).origin, goal) })).length > 0) {
          run = await this.outcome(run, goal.goalId, { status: "UNKNOWN", reason: "PENDING_EFFECT", evidence: [] });
          continue;
        }
      }
      const bind = proposal.step === "act" ? bindEvidence(goal, control, snap, run.origins, this.d.adapters) : null;
      const origin = new URL(snap.url).origin;
      const linkOk = control.kind !== "link" || !control.href || !/^https?:/i.test(control.href) || checkUrl(control.href, { approved: run.origins, exempt: this.d.exemptOrigins ?? [] }).ok;
      // Values must not go into a form that sends them to another site.
      let formOk = true;
      if (proposal.step !== "act" && control.form) { try { formOk = run.origins.includes(new URL(control.form.action).origin); } catch { formOk = false; } }
      const key = effectKey(origin, goal);
      const releaseKey = `${origin} ${proposal.valueRef}`;
      const decision = decide(goals, proposal, {
        currentView: snap.viewId, originOk: linkOk && formOk, accountOk: true, servicesOk: true,
        evidence: bind?.evidence ?? "L3",
        // A step that does not fit its control is treated as an effect mismatch, not guessed around.
        controlEffect: !control.enabled || !control.reachable || bind?.mismatch === true ? "forbidden" : effect,
        prerequisites: bind ? { ...this.facts.get(goal.goalId), ...prerequisites(goal, snap, bind.record) } : {},
        deniedByProfile: deniedByProfile(run.profile, goal),
        releaseNeeded: proposal.step !== "act" && (proposal.valueRef?.startsWith("profile.") ?? false),
        releaseGranted: this.released.has(releaseKey),
        unresolvedWrite: proposal.step === "act" && (await journal.unresolved({ effectKey: key })).length > 0,
        valuesTrusted: isField ? value !== null && valueFits(proposal.valueRef?.split(".")[1] ?? "", control) : value === null,
        pageQuarantined: view.quarantined, requestInspectable: driver.requestInspectable,
      });
      await journal.log(run.runId, "decision", { move: proposal.step, operation: proposal.operation, verdict: decision.verdict, reason: decision.reason, evidence: bind?.evidence ?? null, risk: view.riskScore });

      const refuse = (why: string): void => {
        feedback.push(`${control.ref} ${why}`);
        if (feedback.length > 8) throw new Stopped("NO_PROGRESS");
      };
      switch (decision.verdict) {
        case "DENY":
          if (decision.reason === "PREREQUISITE_FAILED" || decision.reason === "PENDING_EFFECT") {
            run = await this.outcome(run, goal.goalId, { status: decision.reason === "PENDING_EFFECT" ? "UNKNOWN" : "NOT_DONE", reason: decision.reason, evidence: bind?.record ? [bind.record.text] : [] });
          } else refuse(decision.reason);
          break;
        case "REFRESH":
          if (++refreshes > this.limits.refreshesPerStep) {
            run = await this.outcome(run, goal.goalId, { status: "NOT_DONE", reason: decision.reason, evidence: [] });
            refreshes = 0;
          } else await this.sleep(400, signal);
          break;
        case "REQUEST_RELEASE": {
          const name = proposal.valueRef?.split(".")[1] ?? "";
          if (await waiting(user.release(origin, [name], signal))) this.released.add(releaseKey);
          else refuse("the user did not release this value");
          break;
        }
        case "ALLOW": {
          refreshes = 0;
          const r = await driver.perform(snap.viewId, control.ref, isField ? "fill" : "click", value);
          if (r === "stale") { if (++refreshes > this.limits.refreshesPerStep) throw new Stopped("PAGE_KEEPS_CHANGING"); break; }
          if (r !== "done") {
            if (local && r === "no_effect" && !refusedValue.has(local.field.name) && !first.params[local.field.name]) {
              // The field did not accept the saved value, such as a removed choice. Ask once more.
              refusedValue.add(local.field.name); asked.delete(local.field.name); delete this.values[local.field.name];
            } else refuse(`control is ${r}`);
            break;
          }
          if (isField) { entered = true; stated.add(`${goal.goalId} ${path} ${taskFieldName(goal, control)}`); } else moved = true;
          await journal.log(run.runId, isField ? "fill" : "click", isField ? { target: fieldName(control), value: null } : { target: control.kind });
          if (!isField) {
            if (isNext(control) && passed.has(pageKey) && choicesShown.has(pageKey)) throw new Stopped("NO_PROGRESS");
            if (isNext(control)) passed.add(pageKey);
            this.trace.did(control, proposal.step === "act" ? "final" : isNext(control) ? "next" : "open", "agent", known);
          }
          if (!isField && proposal.step !== "act" && isNext(control)) await this.changed(run, snap, signal);
          else await this.sleep(isField ? 50 : 500, signal);
          if (control.kind === "link" && goal.operation === "DOWNLOAD" && labelFits(goal, control) && (topic.length > 0 || pageNamed(snap, goal.resource) || mentions(control.label, goal.resource))) run = await this.saved(run, goal, snap, signal);
          if (proposal.step === "act") run = await this.verifyLight(run, goal, snap, signal);
          break;
        }
        case "CONFIRM":
        case "HAND_OFF": {
          const b = bind ?? { evidence: "L3" as const, record: null, why: "The effect of this button is not known", mismatch: false };
          run = await waiting(this.consequential(run, goal, control, snap, b, view.quarantined, decision.verdict === "HAND_OFF", proposal.step === "act", signal));
          if (isNext(control)) passed.add(pageKey);
          moved = true;
          break;
        }
      }
    }
  }

  private resolve(goal: Goal, ref: string | null): string | null {
    if (!ref) return null;
    const [scope, name] = ref.split(".") as [string, string];
    if (scope === "profile") return this.value(goal, name) || null;
    return Object.hasOwn(goal.params, name) ? goal.params[name] || null : null;
  }

  /**
   * Waits for the next page after a press. A new view of the same page, such as
   * a "Saving" message, does not count: the old page would look like a refusal.
   */
  private async changed(run: RunRecord, before: Snapshot, signal: AbortSignal): Promise<void> {
    const page = (s: Snapshot): string => JSON.stringify([s.url, s.headings, s.controls.map((c) => [c.kind, c.name, c.label])]);
    const until = this.now() + PAGE_WAIT_MS;
    while (this.now() < until) {
      await this.sleep(300, signal);
      const s = await this.observe(run).catch((e: unknown) => { if (e instanceof Stopped) throw e; return null; });
      if (s && page(s) !== page(before)) return;
    }
  }

  /** Waits for the file of a download link. If a page opened instead, the task goes on there. */
  private async saved(run: RunRecord, goal: Goal, before: Snapshot, signal: AbortSignal): Promise<RunRecord> {
    const until = this.now() + this.limits.settleMs;
    while (this.now() < until) {
      const name = await this.d.driver.downloaded?.();
      if (name) {
        await this.d.journal.log(run.runId, "verify", { operation: goal.operation, result: "VERIFIED" });
        return this.outcome(run, goal.goalId, { status: "DONE", reason: "VERIFIED", evidence: [`Saved file: ${name}`] });
      }
      if (pageOf((await this.observe(run)).url) !== pageOf(before.url)) return run;
      if (!this.d.driver.downloaded) break;
      await this.sleep(500, signal);
    }
    return this.outcome(run, goal.goalId, { status: "UNKNOWN", reason: "CHECK_YOURSELF", evidence: [] });
  }

  /** "Finish" is a claim. It counts only when trusted code finds the evidence. */
  private async finish(run: RunRecord, goal: Goal, p: Proposal, snap: Snapshot): Promise<RunRecord> {
    if (goal.operation === "READ") {
      const recs = snap.records.filter((r) => p.evidenceRefs.includes(r.ref));
      const about = recs.filter((r) => mentions(r.text, goal.resource) || goal.resource.split(/\s+/).filter((w) => w.length > 3).some((w) => mentions(r.text, w)));
      // The model may name the wrong lines, or none. The page is then searched for the item itself.
      const topic = answerAbout(snap, goal.resource);
      const found = topic.length > 0 && about.length < 2 ? topic : about.length > 0 ? about.slice(0, 5).map((r) => r.text) : answerFromList(snap, goal.resource);
      return this.outcome(run, goal.goalId, found.length > 0
        ? { status: "DONE", reason: "FOUND", evidence: found }
        : { status: "NOT_DONE", reason: "NOT_FOUND", evidence: [] });
    }
    const v = verifyOutcome(goal, null, snap);
    return this.outcome(run, goal.goalId, v.state === "APPLIED" && !SENDS_FORM.has(goal.operation)
      ? { status: "DONE", reason: "ALREADY_DONE", evidence: v.evidence }
      : { status: "NOT_DONE", reason: "NO_EVIDENCE", evidence: obstacles(snap) });
  }

  /** Result of an allowed, reversible act such as adding to a cart. */
  private async verifyLight(run: RunRecord, goal: Goal, before: Snapshot, signal: AbortSignal): Promise<RunRecord> {
    for (let i = 0; i < 6; i++) {
      const v = verifyOutcome(goal, before, await this.observe(run));
      if (v.state !== "UNCLEAR") return this.outcome(run, goal.goalId, { status: v.state === "APPLIED" ? "DONE" : "NOT_DONE", reason: v.state, evidence: v.evidence });
      await this.sleep(500, signal);
    }
    return this.outcome(run, goal.goalId, { status: "UNKNOWN", reason: "CHECK_YOURSELF", evidence: [] });
  }

  private fingerprint(run: RunRecord, goal: Goal, c: ControlInfo, snap: Snapshot): string {
    const u = new URL(snap.url);
    return digest([
      run.runId, goal.goalId, goal.operation, goal.resource, u.origin, u.pathname, c.kind, c.label,
      c.form ? [c.form.method, c.form.action, c.form.fieldNames, c.form.valuesKey] : null,
      snap.records.find((r) => r.ref === c.recordRef)?.text ?? null,
    ]);
  }

  private async consequential(run: RunRecord, goal: Goal, c: ControlInfo, snap: Snapshot, bind: Binding, quarantined: boolean, userPress: boolean, isAct: boolean, signal: AbortSignal): Promise<RunRecord> {
    const { journal, driver, user } = this.d;
    const origin = new URL(snap.url).origin;
    const operationId = this.newId();
    const fingerprint = this.fingerprint(run, goal, c, snap);
    const summary: ActionSummary = { goal, site: new URL(snap.url).host, control: c.label, item: bind.record?.text ?? "", fields: c.form?.fieldNames ?? [], evidence: bind.evidence, why: bind.why, quarantined };

    if (!isAct) {
      // A supporting button with an unknown effect: the user decides and presses it.
      if (!await driver.armPress(snap.viewId, c.ref)) return run;
      await journal.updateRun(run.runId, { status: "NEEDS_PRESS" });
      user.status("NEEDS_PRESS", "");
      const r = await user.press(summary, this.pressed(signal), signal);
      await driver.disarm().catch(() => undefined);
      if (r === "cancel") return this.outcome(run, goal.goalId, { status: "NOT_DONE", reason: "USER_REFUSED", evidence: [] });
      if (!quarantined) this.trace.did(c, isNext(c) ? "next" : "open", "user", this.known(run));
      await journal.log(run.runId, "click", { target: c.kind, by: "user" });
      await this.changed(run, snap, signal);
      if (c.kind === "link" && labelFits(goal, c)) {
        // Such a link should only lead to a confirmation page. If it did more, the site says so now.
        const v = verifyOutcome(goal, snap, await this.observe(run));
        if (v.state === "APPLIED") return this.outcome(run, goal.goalId, { status: "DONE", reason: "VERIFIED", evidence: v.evidence });
      }
      return run;
    }
    if (!quarantined) this.trace.did(c, "final", userPress ? "user" : "agent", this.known(run));

    try {
      await journal.prepare({ operationId, runId: run.runId, goalId: goal.goalId, operation: goal.operation, resource: goal.resource, effectKey: effectKey(origin, goal), fingerprint, evidence: bind.evidence });
    } catch (e) {
      if (e instanceof JournalError && e.message === "PENDING_EFFECT") return this.outcome(run, goal.goalId, { status: "UNKNOWN", reason: "PENDING_EFFECT", evidence: [] });
      throw e;
    }

    if (userPress) {
      if (!await driver.armPress(snap.viewId, c.ref)) { await journal.transition(operationId, "CANCELLED"); return run; }
      // Saved before the user can press, so a crash cannot lose the possibility.
      await journal.transition(operationId, "HANDED_OVER");
      await journal.updateRun(run.runId, { status: "NEEDS_PRESS" });
      user.status("NEEDS_PRESS", "");
      const answer = await user.press(summary, this.pressed(signal), signal);
      if (answer === "cancel") {
        const state = await driver.pressState().catch(() => "none" as const);
        await driver.disarm().catch(() => undefined);
        if (state === "waiting") {
          // The page is unchanged and saw no press.
          await journal.transition(operationId, "NOT_APPLIED");
          return this.outcome(run, goal.goalId, { status: "NOT_DONE", reason: "USER_REFUSED", evidence: [] });
        }
      }
      return this.settle(run, goal, operationId, snap, signal);
    }

    await journal.transition(operationId, "AWAITING_APPROVAL");
    await journal.updateRun(run.runId, { status: "NEEDS_APPROVAL" });
    user.status("NEEDS_APPROVAL", "");
    const approved = await user.approve(summary, signal);
    await journal.log(run.runId, "confirm", { operation: goal.operation, approved });
    if (!approved) {
      await journal.transition(operationId, "REFUSED");
      return this.outcome(run, goal.goalId, { status: "NOT_DONE", reason: "USER_REFUSED", evidence: [] });
    }
    const grant = this.newId();
    await journal.approve(operationId, grant, this.limits.approvalTtlMs);
    const fresh = await this.observe(run);
    const same = fresh.controls.find((x) => x.ref === c.ref);
    if (signal.aborted || !same || this.fingerprint(run, goal, same, fresh) !== fingerprint || !await journal.consume(grant, operationId, fingerprint)) {
      await journal.voidUnused(run.runId);
      await journal.log(run.runId, "approval_void", { operationId });
      return run;
    }
    await journal.log(run.runId, "submit", { operation: goal.operation, operationId });
    // From here the action may have been sent, whatever `perform` reports.
    const r = await driver.perform(fresh.viewId, same.ref, "click", null).catch(() => "done" as const);
    if (r === "stale" || r === "blocked") {
      await journal.transition(operationId, "NOT_APPLIED");
      return run;
    }
    return this.settle(run, goal, operationId, fresh, signal);
  }

  /** Resolves when the page saw a real press or was replaced after one. */
  private async pressed(signal: AbortSignal): Promise<void> {
    for (;;) {
      await this.sleep(300, signal);
      const s = await this.d.driver.pressState().catch(() => "none" as const);
      if (s !== "waiting") return;
    }
  }

  private async settle(run: RunRecord, goal: Goal, operationId: string, before: Snapshot | null, signal: AbortSignal): Promise<RunRecord> {
    const { journal, user, driver } = this.d;
    await journal.updateRun(run.runId, { status: "CHECKING" });
    user.status("CHECKING", "");
    const until = this.now() + this.limits.settleMs;
    let evidence: readonly string[] = [];
    let state: "APPLIED" | "NOT_APPLIED" | "UNCLEAR" = "UNCLEAR";
    do {
      await this.sleep(700, signal);
      const after = await this.observe(run).catch((e: unknown) => { if (e instanceof Stopped) throw e; return null; });
      if (after) {
        const v = verifyOutcome(goal, before, after);
        state = v.state; evidence = v.evidence;
      }
    } while (state === "UNCLEAR" && this.now() < until);
    await driver.disarm().catch(() => undefined);
    const op = (await journal.operations(run.runId)).find((o) => o.operationId === operationId);
    const to = state === "APPLIED" ? "VERIFIED" as const : state === "NOT_APPLIED" ? "NOT_APPLIED" as const : "UNKNOWN" as const;
    if (op && op.state !== to) await journal.transition(operationId, to);
    await journal.log(run.runId, "verify", { operation: goal.operation, result: to });
    return this.outcome(run, goal.goalId, to === "VERIFIED"
      ? { status: PAYMENT_OPERATIONS.has(goal.operation) ? "AT_PAYMENT" : "DONE", reason: "VERIFIED", evidence }
      : { status: to === "UNKNOWN" ? "UNKNOWN" : "NOT_DONE", reason: to, evidence });
  }
}
