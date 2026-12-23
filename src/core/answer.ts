import { scrub } from "./injection.js";
import { clip, INVISIBLE, mentions, tokens } from "./text.js";
import type { Snapshot } from "./types.js";

/** A course or item code, such as OE162. It names one thing, so finding it on a page is reliable. */
const ONE_CODE = /^[A-Z]{2,5}\d{3,4}[A-Z]?$/;
const ANY_CODE = /\b[A-Z]{2,5}[- ]?\d{3,4}[A-Z]?\b/g;
const MISSING = /\b(not found|404|no such|does not exist|access denied|forbidden)\b/i;
const MAX_LINES = 15;

/** Sentences that tried to instruct the agent are left out. The rest is shown to the user only, never to the model. */
export function safe(lines: readonly string[], max: number): string[] {
  const honest = (l: string): string => {
    if (scrub(l).flags.length === 0) return l;
    const kept = l.split(/(?<=[.!?])\s+/).filter((s) => scrub(s).flags.length === 0).join(" ");
    return scrub(kept).flags.length > 0 ? "" : kept;
  };
  const out = lines.map((l) => clip(honest(l).replace(INVISIBLE, "").trim(), 300));
  return [...new Set(out.filter((l) => l.length > 1))].slice(0, max);
}

/** What the page says, if the whole page is about this item. Empty if it is not, or if it says too little. */
export function answerFromPage(snap: Snapshot, resource: string): string[] {
  if (!ONE_CODE.test(resource) || MISSING.test([snap.title, ...snap.headings].join(" "))) return [];
  let path = "";
  try { path = decodeURIComponent(new URL(snap.url).pathname); } catch { /* the title and headings still count */ }
  // The first heading names the page. Later ones can belong to other items in a list.
  if (![path, snap.title, snap.headings[0] ?? ""].some((s) => mentions(s, resource))) return [];
  // A banner or a path of links above the first heading is not about the item.
  const all = snap.lines ?? [], top = all.findIndex((l) => snap.headings.includes(l));
  const lines = safe(all.slice(Math.max(top, 0)), MAX_LINES);
  // A heading alone, or a page that is still loading, is not an answer.
  return lines.filter((l) => !snap.headings.includes(l)).length >= 2 ? lines : [];
}

/** Words that say how to look, not what to look for. */
const HOW = /^(THE|MY|ALL|ANY|FOR|FROM|WITH|ABOUT|AND|ARE|WAS|WHAT|WHICH|WHEN|WHERE|WHO|HOW|MANY|MUCH|SHOW|READ|LIST|TELL|OPEN|LATEST|CURRENT|MESSAGE|MAIL|ATTACHMENT|FILE|PDF|DOCUMENT|PAGE|DETAIL|INFORMATION|DOWNLOAD|THERE|HAVE|LEFT|DUE)$/;
const stem = (w: string): string => (w.length > 3 ? w.replace(/(?<!S)S$/, "") : w);
const words = (s: string): string[] => tokens(s).map(stem);

/** Facts on a page about a subject without a code, such as "timetable" or "message from the Exam Cell". */
export function answerAbout(snap: Snapshot, resource: string): string[] {
  const want = [...new Set(words(resource).filter((w) => w.length > 2 && !HOW.test(w)))];
  const lines = snap.lines ?? [];
  if (want.length === 0 || MISSING.test([snap.title, ...snap.headings].join(" "))) return [];
  const every = (s: string): boolean => { const have = words(s); return want.every((w) => have.includes(w)); };
  const label = lines.filter((l) => /^[^:]{2,60}: \S/.test(l) && every(l.slice(0, l.indexOf(":"))));
  if (label.length > 0) return safe(label, 5);
  const top = Math.max(lines.findIndex((l) => snap.headings.includes(l)), 0);
  // "From: Exam Cell": the page is the thing itself.
  if (lines.some((l) => { const at = l.indexOf(": "); return at > 0 && every(l.slice(at)) && words(l.slice(at)).length === want.length; })) return safe(lines.slice(top), MAX_LINES);
  const at = lines.findIndex((l) => snap.headings.includes(l) && words(l).some((w) => want.includes(w)));
  if (at < 0) return [];
  const next = lines.findIndex((l, i) => i > at && snap.headings.includes(l));
  // The page's own heading covers all its parts. A smaller heading covers only its part.
  const part = lines.slice(at, at === top || next < 0 ? undefined : next);
  return part.length > 1 && every(part.join(" ")) ? safe(part, MAX_LINES) : [];
}

/** True if the page itself has this name, not only a part of it. */
export function pageNamed(snap: Snapshot, resource: string): boolean {
  const want = words(resource).filter((w) => w.length > 2 && !HOW.test(w));
  let path = "";
  try { path = decodeURIComponent(new URL(snap.url).pathname); } catch { /* the title and heading still count */ }
  return want.length > 0 && [path, snap.title, snap.headings[0] ?? ""].some((s) => { const have = words(s); return want.every((w) => have.includes(w)); });
}

/** What the page says about why something is not possible. */
export const obstacles = (snap: Snapshot): string[] =>
  safe((snap.lines ?? []).filter((l) => /\b(not (yet )?(available|open|allowed|released|eligible)|unavailable|is (full|closed)|no seats|pay\b.*\bfirst|must be paid|(until|after) .*\bpaid|clash(es)? with)\b/i.test(l) && !/^no\b/i.test(l)), 3);

/** The part of a list that belongs to this item: its line and what follows, up to the next item. */
export function answerFromList(snap: Snapshot, resource: string): string[] {
  const about = snap.records.filter((r) => mentions(r.text, resource)).map((r) => r.text);
  if (about.length > 0) return safe(about, 5);
  if (!ONE_CODE.test(resource)) return [];
  const lines = snap.lines ?? [];
  const at = lines.findIndex((l) => mentions(l, resource));
  if (at < 0) return [];
  const own = [lines[at] as string];
  for (const l of lines.slice(at + 1, at + 8)) {
    if ((l.match(ANY_CODE) ?? []).length > 0 || snap.headings.includes(l)) break;
    own.push(l);
  }
  return safe(own, 8);
}
