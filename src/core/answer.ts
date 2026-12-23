import { scrub } from "./injection.js";
import { clip, INVISIBLE, mentions } from "./text.js";
import type { Snapshot } from "./types.js";

/** A course or item code, such as OE162. It names one thing, so finding it on a page is reliable. */
const ONE_CODE = /^[A-Z]{2,5}\d{3,4}[A-Z]?$/;
const ANY_CODE = /\b[A-Z]{2,5}[- ]?\d{3,4}[A-Z]?\b/g;
const MISSING = /\b(not found|404|no such|does not exist|access denied|forbidden)\b/i;
const MAX_LINES = 15;

/** Lines that tried to instruct the agent are left out. The rest is shown to the user only, never to the model. */
function safe(lines: readonly string[], max: number): string[] {
  const out = lines.map((l) => (scrub(l).flags.length > 0 ? "" : clip(l.replace(INVISIBLE, "").trim(), 300)));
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
