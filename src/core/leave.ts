import { MONTH, readWhen } from "./everyday.js";

const TYPE = /\b(on[- ]duty|[a-z]+)\s+leave\b/i;
const NOT_A_TYPE = /^(a|an|the|my|for|of|to|take|apply|submit|request|day|days|s|some|new|on|and)$/i;
const RELATIVE = /\b(today|tomorrow|tonight|(next|this|coming)\s+\w+|(sun|mon|tues|wednes|thurs|fri|satur)day)\b/i;

/**
 * Leave type, dates and reason from the user's words. Only full dates count:
 * the site has its own "today", so words such as "tomorrow" are asked on the form.
 */
export function leaveValues(clause: string, now: Date): { readonly values: Record<string, string>; readonly question: string | null } {
  const values: Record<string, string> = {};
  const type = TYPE.exec(clause)?.[1];
  if (type && !NOT_A_TYPE.test(type)) values["leaveType"] = type.toLowerCase().replace("-", " ");
  // "from 1 to 3 December 2026"
  let rest = clause.replace(new RegExp(String.raw`\b(\d{1,2})(?:st|nd|rd|th)?\s*(to|until|till|-|–)\s*(\d{1,2})(?:st|nd|rd|th)?\s+(${MONTH}(?:,?\s+\d{4})?)`, "i"), "$1 $4 to $3 $4");
  const dates: string[] = [];
  for (let i = 0; i < 2 && !(i === 0 && RELATIVE.test(rest)); i++) {
    const w = readWhen(rest, now, true);
    if (w.question) return { values, question: w.question };
    if (!w.date) break;
    dates.push(w.date); rest = w.rest;
  }
  const bare = rest.slice((/\bleave\b/i.exec(rest)?.index ?? 0));
  const days = /\b(?:for\s+)?(\d{1,2}|a|one|two|three|four|five)[- ]days?\b/i.exec(rest);
  const [from, to] = dates;
  if (from) {
    values["fromDate"] = from;
    if (to) values["toDate"] = to;
    else if (days) {
      const n = Number(days[1]) || ["", "one", "two", "three", "four", "five"].indexOf((days[1] as string).toLowerCase().replace(/^a$/, "one"));
      const [y, m, d] = from.split("-").map(Number) as [number, number, number];
      values["toDate"] = new Date(Date.UTC(y, m - 1, d + n - 1)).toISOString().slice(0, 10);
    } else if (!/\bfrom\b/i.test(clause)) values["toDate"] = from;
  }
  if (values["toDate"] && from && values["toDate"] < from) return { values, question: "The leave ends before it starts. Which dates are right?" };
  const why = /\b(?:because(?:\s+of)?|due to|reason(?:\s+is)?\s*[:=]?|as|for(?!\s+(?:\d|a day|one|two|three|four|five)))\s+(.+)$/i.exec(bare.replace(/^leave\b/i, ""))?.[1]?.replace(/[\s.,;]+$/, "");
  if (why) values["reason"] = why.slice(0, 200);
  return { values, question: null };
}
