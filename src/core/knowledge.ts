import type { Backend } from "../storage/backend.js";
import type { SiteAdapter } from "./effects.js";
import { fieldName, FORM_OPERATIONS, isNext, safeText, type FieldInfo, type PageField } from "./fields.js";
import { redact } from "./redact.js";
import { tokens } from "./text.js";
import type { ControlInfo, Goal, Operation, Snapshot } from "./types.js";

/**
 * What earlier, verified tasks showed about a site. Pages are the nodes of the
 * graph and `navigation` holds its edges. It contains structure and variable
 * names only: no values, addresses with query text, credentials or approvals.
 * It suggests what to ask and where to go. The live page and the policy decide.
 */
export interface Catalog {
  readonly id: string;
  readonly version: number;
  readonly origin: string;
  readonly operation: Operation;
  readonly topic: string;
  readonly runs: number;
  readonly createdAt: number;
  readonly updatedAt: number;
  // The seven schemas.
  readonly form: readonly { readonly page: string; readonly fields: readonly FieldInfo[] }[];
  readonly navigation: readonly { readonly from: string; readonly to: string; readonly via: string }[];
  readonly workflow: readonly { readonly page: string; readonly path: string; readonly title: string }[];
  readonly extraction: readonly { readonly page: string; readonly columns: readonly string[] }[];
  readonly action: readonly { readonly page: string; readonly label: string; readonly effect: "open" | "next" | "final"; readonly by: "user" | "agent" }[];
  readonly verification: { readonly page: string; readonly result: string; readonly reason: string };
  readonly endpoint: readonly { readonly page: string; readonly label: string; readonly method: string; readonly address: string; readonly fields: readonly string[] }[];
}

const KEEP_MS = 180 * 24 * 60 * 60_000;
const MAX_CATALOGS = 200;

/** Path without query text. Segments that look like identifiers become ":id". */
export function pathShape(url: string): string {
  const u = new URL(url);
  return u.pathname.split("/").map((s) => {
    let t = s; try { t = decodeURIComponent(s); } catch { return ":id"; }
    return /\d{4,}/.test(t) || t.length > 32 || /^[0-9a-f-]{12,}$/i.test(t) || redact(t, []) !== t.normalize("NFKC") ? ":id" : s;
  }).join("/");
}
const buttonFields = (c: ControlInfo): string[] => [...(c.form?.fieldNames ?? [])].sort();

/** Records one goal's visit. Kept in memory and saved only after the result was verified. */
export class Trace {
  private pages: { page: string; path: string; title: string; fields: FieldInfo[]; columns: string[] }[] = [];
  private navigation: { from: string; to: string; via: string }[] = [];
  private action: Catalog["action"][number][] = [];
  private endpoint: Catalog["endpoint"][number][] = [];
  private at = "";
  private via: string | null = null;

  see(snap: Snapshot, fields: readonly PageField[], known: readonly string[]): string {
    const path = pathShape(snap.url);
    const info = fields.map((f): FieldInfo => ({
      name: f.name, label: safeText(f.label, known) || f.name, kind: f.kind, format: f.format, required: f.required,
      options: f.options.length > 40 ? [] : f.options.map((o) => safeText(o, known)).filter(Boolean),
    }));
    let p = this.pages.find((x) => x.path === path && (x.fields.length === 0 ? info.length === 0 : info.some((f) => x.fields.some((y) => y.name === f.name))));
    if (!p) {
      const title = snap.headings.map((h) => safeText(h, known)).find(Boolean) ?? "";
      p = { page: `p${this.pages.length + 1}`, path, title: title || `Page ${this.pages.length + 1}`, fields: [], columns: [] };
      this.pages.push(p);
    }
    const page = p;
    page.fields.push(...info.filter((f) => !page.fields.some((y) => y.name === f.name)));
    page.columns = [...new Set([...page.columns, ...snap.records.flatMap((r) => Object.keys(r.cells)).map((k) => safeText(k, known)).filter(Boolean)])].slice(0, 20);
    if (this.at && this.at !== page.page && this.via !== null && !this.navigation.some((n) => n.from === this.at && n.to === page.page)) {
      this.navigation.push({ from: this.at, to: page.page, via: this.via });
    }
    if (this.at !== page.page) this.via = null;
    this.at = page.page;
    return page.page;
  }

  did(c: ControlInfo, effect: "open" | "next" | "final", by: "user" | "agent", known: readonly string[]): void {
    const label = safeText(c.label, known);
    this.via = label;
    if (!label || !this.at) return;
    const page = this.at;
    this.action = [...this.action.filter((a) => !(a.page === page && a.label === label)), { page, label, effect, by }];
    if (c.form) {
      const u = new URL(c.form.action);
      this.endpoint = [...this.endpoint.filter((e) => !(e.page === page && e.label === label)), { page, label, method: c.form.method, address: u.origin + pathShape(u.href), fields: buttonFields(c) }];
    }
  }

  build(goal: Goal, origin: string, result: string, reason: string, known: readonly string[]): Omit<Catalog, "id" | "version" | "runs" | "createdAt" | "updatedAt"> | null {
    if (this.pages.length === 0) return null;
    return {
      origin, operation: goal.operation, topic: safeText(goal.resource, known),
      form: this.pages.filter((p) => p.fields.length > 0).map((p) => ({ page: p.page, fields: p.fields })),
      navigation: this.navigation, workflow: this.pages.map(({ page, path, title }) => ({ page, path, title })),
      extraction: this.pages.filter((p) => p.columns.length > 0).map((p) => ({ page: p.page, columns: p.columns })),
      action: this.action, verification: { page: this.at, result, reason }, endpoint: this.endpoint,
    };
  }
}

const shape = (c: Pick<Catalog, "form" | "navigation" | "workflow" | "action" | "endpoint">): string => JSON.stringify([c.form, c.navigation, c.workflow, c.action.map((a) => [a.page, a.label, a.effect]), c.endpoint]);

export class Knowledge {
  constructor(private readonly backend: Backend, private readonly now: () => number = Date.now) {}

  async list(): Promise<Catalog[]> {
    return (await this.backend.tx((t) => t.all<Catalog>("knowledge"))).filter((c) => c.updatedAt > this.now() - KEEP_MS).sort((a, b) => b.updatedAt - a.updatedAt);
  }
  remove(id: string): Promise<void> { return this.backend.tx((t) => t.del("knowledge", id)); }

  /** Exact site and task type. Among several forms on one site, the wording must overlap. */
  async recall(origin: string, goal: Goal): Promise<Catalog | null> {
    const near = (await this.list()).filter((c) => c.origin === origin && c.operation === goal.operation);
    if (!FORM_OPERATIONS.has(goal.operation)) return near[0] ?? null;
    const generic = new Set(["FORM", "THE", "A", "TO", "FOR", "ONLINE", "PAGE"]);
    const words = (s: string): string[] => tokens(s).filter((w) => !generic.has(w));
    const want = new Set(words(goal.resource));
    const score = (c: Catalog): number => { const w = words(c.topic); return want.size === 0 && w.length === 0 ? 1 : w.filter((x) => want.has(x)).length; };
    return near.map((c) => [score(c), c] as const).filter(([n]) => n > 0).sort((a, b) => b[0] - a[0])[0]?.[1] ?? null;
  }

  async learn(goal: Goal, found: NonNullable<ReturnType<Trace["build"]>>, newId: () => string): Promise<Catalog> {
    const old = await this.recall(found.origin, goal);
    const at = this.now();
    const next: Catalog = {
      ...found, topic: found.topic || (old?.topic ?? ""), id: old?.id ?? newId(), createdAt: old?.createdAt ?? at, updatedAt: at, runs: (old?.runs ?? 0) + 1,
      version: old ? old.version + (shape(old) === shape(found) ? 0 : 1) : 1,
    };
    await this.backend.tx(async (t) => {
      await t.put("knowledge", next.id, next);
      const all = (await t.all<Catalog>("knowledge")).sort((a, b) => b.updatedAt - a.updatedAt);
      for (const c of all.slice(MAX_CATALOGS)) await t.del("knowledge", c.id);
    });
    return next;
  }
}

/** Where the live page sits in the graph, or null if it differs. */
export function locate(cat: Catalog, snap: Snapshot, fields: readonly PageField[]): string | null {
  const path = pathShape(snap.url);
  const names = new Set(fields.map((f) => f.name));
  return cat.workflow.find((p) => {
    const known = cat.form.find((f) => f.page === p.page)?.fields ?? [];
    return p.path === path && known.length === names.size && known.every((f) => names.has(f.name));
  })?.page ?? null;
}

/**
 * The "Next" button of this page, if everything about it equals what the user
 * pressed or a reviewed adapter allowed in an earlier verified task.
 */
export function learnedNext(cat: Catalog, page: string, snap: Snapshot): ControlInfo | null {
  const known = cat.action.filter((a) => a.page === page && a.effect === "next");
  const hits = snap.controls.filter((c) => c.enabled && c.reachable && isNext(c) && c.form !== null && !c.form.scripted && known.some((a) => a.label === c.label.replace(/\s+/g, " ").trim()) &&
    cat.endpoint.some((e) => e.page === page && e.label === c.label && e.method === c.form?.method && e.address === new URL(c.form.action).origin + pathShape(c.form.action) && e.fields.join() === buttonFields(c).join()));
  return hits.length === 1 ? hits[0] as ControlInfo : null;
}

/** Every field of the learned form, once, in page order. */
export function learnedFields(cat: Catalog): (FieldInfo & { page: string })[] {
  const seen = new Set<string>();
  return cat.form.flatMap((f) => f.fields.filter((x) => !seen.has(x.name) && seen.add(x.name)).map((x) => ({ ...x, page: cat.workflow.find((p) => p.page === f.page)?.title ?? "" })));
}

export const draftButton = (adapters: readonly SiteAdapter[], c: ControlInfo, snap: Snapshot): boolean => isNext(c) && adapters.some((a) => a.origin === new URL(snap.url).origin && a.savesDraft?.(c, snap) === true);
export { fieldName };
