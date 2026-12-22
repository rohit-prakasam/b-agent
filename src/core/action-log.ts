import type { EventRecord, RunRecord } from "./journal.js";

/** Local time with its offset, for example 2027-01-05T09:30:00.000+05:30. */
export function stamp(at: number, offsetMin = -new Date(at).getTimezoneOffset()): string {
  const two = (n: number): string => String(Math.floor(Math.abs(n))).padStart(2, "0");
  return `${new Date(at + offsetMin * 60_000).toISOString().slice(0, -1)}${offsetMin < 0 ? "-" : "+"}${two(offsetMin / 60)}:${two(Math.abs(offsetMin) % 60)}`;
}

/** The action log as JSONL: one JSON object per line. Events hold names and codes, never values. */
export function toJsonl(run: RunRecord, events: readonly EventRecord[]): string {
  return events.map((e) => JSON.stringify(Object.assign({ t: "", step: 0, run_id: "", action: "" }, e.detail, { t: stamp(e.at), step: e.step, run_id: run.runId, action: e.action }))).join("\n") + (events.length > 0 ? "\n" : "");
}
