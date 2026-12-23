import { build } from "esbuild";
import type { Browser } from "playwright-core";
// @ts-expect-error plain JavaScript module
import { startCampus } from "../demo-portal/campus.mjs";
import * as A from "../src/index.js";
import type { PageReader } from "../src/page-reader/index.js";

declare global { var __r: PageReader }

let script: Promise<string> | null = null;
const reader = (): Promise<string> => script ??= build({ stdin: { contents: 'import {createPageReader} from "./src/page-reader/index.ts"; globalThis.__r ??= createPageReader();', resolveDir: process.cwd() }, bundle: true, write: false, format: "iife", target: "es2022" }).then((o) => o.outputFiles[0]!.text);

export interface CampusOptions {
  readonly planner: A.Planner;
  readonly site?: { cards?: boolean; clashing?: boolean; login?: boolean; taken?: string[]; paid?: boolean };
  readonly path?: string;
  readonly refuse?: boolean;
  readonly details?: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal;
}

/** Runs one request on a fresh copy of the student portal. The "user" signs in and presses what is highlighted. */
export async function campus(browser: Browser, request: string, o: CampusOptions) {
  const site = await startCampus({ login: false, ...o.site });
  const ctx = await browser.newContext({ viewport: { width: 412, height: 800 } });
  const page = await ctx.newPage();
  const calls: string[] = [], reasons: string[] = [], notices: string[] = [], sent: string[] = [], presses: string[] = [], paths: string[] = [];
  try {
    page.on("framenavigated", (f) => { if (f === page.mainFrame()) paths.push(new URL(f.url()).pathname.replace(/^\/r\/\w+/, "")); });
    await page.goto(site.home.replace(/\/home$/, o.path ?? "/home"));
    let file: string | null = null;
    page.on("download", (d) => { file = d.suggestedFilename(); });
    const src = await reader();
    const ready = async (): Promise<void> => { await page.waitForLoadState("domcontentloaded"); await page.evaluate(src); };
    const driver: A.Driver = {
      requestInspectable: false,
      observe: async () => { await ready(); return page.evaluate(() => globalThis.__r.snapshot()); },
      perform: async (v, r, a, x) => { await ready(); return page.evaluate(([v, r, a, x]) => globalThis.__r.perform(v!, r!, a as "click", x!), [v, r, a, x] as const); },
      armPress: async (v, r) => { await ready(); return page.evaluate(([v, r]) => globalThis.__r.armPress(v!, r!), [v, r] as const); },
      pressState: () => page.evaluate(() => globalThis.__r?.pressState() ?? ("none" as const)),
      disarm: async () => { await page.evaluate(() => globalThis.__r?.disarm()); },
      downloaded: async () => { const f = file; file = null; return f; },
    };
    const user: A.UserPort = {
      status: (s, why) => { if (calls.at(-1) !== s) calls.push(s); if (why) reasons.push(why); },
      approve: async () => { calls.push("approve"); return !o.refuse; },
      press: async (a, pressed) => {
        presses.push(a.control);
        if (o.refuse) return "cancel";
        const box = await page.evaluate(() => { const b = [...document.documentElement.children].at(-1)!.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; });
        await page.mouse.click(box.x, box.y); await pressed; return "continue";
      },
      release: async (_s, n) => { calls.push(`release:${n}`); return true; },
      details: async (r) => { calls.push(`details:${r.fields.map((f) => f.name)}`); return o.details ?? null; },
      takeOver: async (r) => {
        calls.push(`take:${r}`);
        if (r !== "NEEDS_LOGIN") return false;
        await page.fill("#username", "asha"); await page.fill("#password", "example"); await page.click("button"); await page.waitForLoadState(); return true;
      },
      notices: (t) => { notices.push(...t); },
    };
    const parsed = A.parseRequest(request);
    const journal = new A.Journal(new A.MemoryBackend());
    const planner: A.Planner = { name: o.planner.name, propose: async (i, s) => { sent.push(i.page); return o.planner.propose(i, s); } };
    if (parsed.questions.length > 0) return { questions: parsed.questions, goals: parsed.goals, status: "ASKED", out: [], calls, reasons, notices, sent, presses, paths, log: site.log as string[][], state: site.state };
    const engine = new A.Engine({ journal, driver, planner, user, profileValues: {}, profile: A.profileFor(site.home), privacyMode: "strict", exemptOrigins: [site.origin], limits: { settleMs: 2500 } });
    await journal.saveRun(A.newRun({ runId: "r", goals: parsed.goals, startUrl: page.url(), origins: [site.origin], profile: A.profileFor(site.home), privacyMode: "strict", planner: planner.name, now: 1 }));
    const run = await engine.run("r", o.signal ?? new AbortController().signal);
    return { questions: [], goals: parsed.goals, status: run.status as string, out: run.goals.map((g) => run.outcomes[g.goalId]), calls, reasons, notices, sent, presses, paths, log: site.log as string[][], state: site.state };
  } finally { await ctx.close(); await site.close(); }
}

/** Stands in for a model: goes to the right section, then to the item, then presses the final button. */
export function campusPlanner(): A.Planner {
  const section: Record<string, RegExp> = { REGISTER_COURSE: /elective|choices/i, DROP_COURSE: /elective|choices/i, PAY_FEE: /^fees$/i, SUBMIT_LEAVE: /^leave$/i, UPDATE_PROFILE: /^profile$/i };
  const final: Record<string, RegExp> = { REGISTER_COURSE: /register|enrol|registration/i, DROP_COURSE: /drop|withdraw/i, PAY_FEE: /^pay rs/i, SUBMIT_LEAVE: /^submit/i, UPDATE_PROFILE: /^save/i, DOWNLOAD: /^download/i };
  return {
    name: "campus",
    propose: async (i) => {
      const goal = i.goals.find((g) => !i.doneGoals.includes(g.goalId))!;
      const rows = <T>(p: string): T[] => i.page.split("\n").filter((l) => l.startsWith(p)).map((l) => JSON.parse(l.slice(p.length)) as T);
      const refused = i.feedback.join(" ");
      const controls = rows<{ ref: string; kind: string; label: string; in?: string }>("control: ").filter((c) => !refused.includes(`${c.ref} `));
      const mine = rows<{ ref: string; matches: string[] }>("record: ").filter((r) => r.matches.includes(goal.goalId)).map((r) => r.ref);
      const about = rows<string[]>("page matches: ").flat().includes(goal.goalId);
      const out = (step: string, controlRef: string | null) => ({ tokens: 0, output: { goalId: goal.goalId, step, operation: goal.operation, resource: goal.resource, controlRef, valueRef: null, evidenceRefs: mine, viewId: i.viewId } });
      const free = (c: { in?: string }): boolean => c.in === undefined || mine.includes(c.in);
      const press = controls.find((c) => c.kind !== "text" && c.kind !== "select" && free(c) && final[goal.operation]?.test(c.label) && (goal.operation !== "DOWNLOAD" || about));
      if (press) return out("act", press.ref);
      if (goal.operation === "READ" && about) return out("finish", null);
      const words = goal.resource.toLowerCase().split(/\W+/).filter((w) => w.length > 3);
      const topic = /message|cell|hostel/i.test(goal.resource) ? /^messages$/i : /dues/i.test(goal.resource) ? /^fees$/i : /notice/i.test(goal.resource) ? /^home$/i : /\d{3}|electives/i.test(goal.resource) ? /elective|choices/i : null;
      const row = controls.find((c) => c.kind === "link" && c.in !== undefined && mine.includes(c.in));
      const named = rows<{ ref: string; text?: string }>("record: ").find((r) => words.filter((w) => w !== "message" && w !== "attachment" && w !== "from").every((w) => (r.text ?? "").toLowerCase().includes(w)));
      const link = row ?? controls.find((c) => c.kind === "link" && named !== undefined && c.in === named.ref) ?? controls.find((c) => c.kind === "link" && (section[goal.operation] ?? topic ?? new RegExp(words.join("|"), "i")).test(c.label));
      return link ? out("open", link.ref) : out("finish", null);
    },
  };
}
