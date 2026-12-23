import type { Operation } from "./types.js";

/**
 * Requests for email, calendar, bills, subscriptions and support tickets.
 * This runs locally. Free text such as an email body becomes a named value,
 * so the model sees that a message exists but never what it says.
 */
const START = String.raw`^\W*(?:(?:please|kindly|can you|could you|i want to|i need to|i would like to|i['’]d like to|help me(?: to)?|also|then|now)\s+)*`;
const re = (s: string): RegExp => new RegExp(START + s, "i");

const MAIL = re(String.raw`(?:(?:send|shoot)\b(?:\s+\S+){0,8}?\s+e?-?mails?\b(?!\s+(?:id|address))|e?-?mail\s+(?!id\b|address\b|is\b|me\b))`);
const DRAFT = re(String.raw`(?:draft|write|compose|prepare)\b(?:\s+\S+){0,6}?\s+e?-?mails?\b`);
const NO_SEND = /\b(?:don['’]?t|do not|without|never)\s+send(?:ing)?\b/i;
const EVENT = re(String.raw`(?:(?:schedule|set ?up|create|arrange|organi[sz]e|add|fix|book|invite)\b(?:\s+\S+){0,8}?\s+meeting|(?:schedule|set ?up|create|arrange|organi[sz]e|add|invite)\b(?:\s+\S+){0,6}?\s+(?:event|reminder|calendar (?:entry|invite))|(?:schedule|set ?up|arrange|book|invite)\b(?:\s+\S+){0,6}?\s+call)\b(?!\s+(?:rooms?|tickets?|planner|halls?|pass(?:es)?)\b)`);
const TO_CALENDAR = re(String.raw`(?:add|put|save|create|schedule|block)\b.*\b(?:to|on|in)\s+(?:my |the )?(?:google |outlook )?calendar\b`);
const CART = /\b(?:cart|basket|bag|tickets?)\b/i;
const CANCEL = re(String.raw`(?:(?:cancel|end|stop|terminate|discontinue)\b.*\b(?:subscription|membership|(?:free )?trial|auto-?renew(?:al)?|autopay)\b|cancel\b.*\bplan\b(?!\s+to\b)|turn off\b.*\bauto-?(?:renew(?:al)?|pay)\b|unsubscribe\b)`);
const TICKET = re(String.raw`(?:(?:raise|open|create|file|submit|log|lodge|register|make)\b(?!\s+for\b)(?:\s+\S+){0,4}?\s+(?:tickets?|complaint|grievance|(?:support|service) request)\b(?!\s+(?:booking|page|counter|price|status))|report\s+(?:an?|the|my)\s+(?:\S+\s+)?(?:problem|issue)\b|(?:contact|write to|message)\s+(?:the\s+)?(?:customer\s+)?(?:support|care|service)\b)`);
const BILL = re(String.raw`(?:(?:recharge|top ?-?up)\b|(?:do|make|get)\b.*\brecharge\b|(?:pay|clear|settle)\b(?!.*\b(?:fees?|tuition|fines?)\b).*\b(?:bills?|recharge|emi)\b)`);

export type Everyday = "SEND_EMAIL" | "OPEN_DRAFT" | "CREATE_EVENT" | "OPEN_TICKET" | "PAY_BILL" | "CANCEL_SUBSCRIPTION";
export function everydayOperation(clause: string): Everyday | null {
  if (MAIL.test(clause)) return NO_SEND.test(clause) ? "OPEN_DRAFT" : "SEND_EMAIL";
  if (DRAFT.test(clause)) return "OPEN_DRAFT";
  if (TO_CALENDAR.test(clause) || (EVENT.test(clause) && !CART.test(clause))) return "CREATE_EVENT";
  if (TICKET.test(clause)) return "OPEN_TICKET";
  if (CANCEL.test(clause)) return "CANCEL_SUBSCRIPTION";
  return BILL.test(clause) ? "PAY_BILL" : null;
}

// ---- free text

const QUOTED = String.raw`"[^"]+"|“[^”]+”|(?<!\w)'[^\n]+?'(?!\w)`;
/** Free text runs to the end, or to a clear start of another task. */
const REST = String.raw`[^;\n]+?(?=\s*(?:[;\n]|$)|[.,]?\s+(?:and then|then|after that)\s+(?:register|enrol|drop|pay|submit|apply|download|check|show|find|add|buy|book|update|open|cancel|send|schedule|raise|recharge)\b)`;
const BODY = new RegExp(String.raw`[\s,]*\b(?:saying(?: that)?|(?:that|which) says|telling (?:him|her|them)(?: that)?|to say(?: that)?|(?:with|and) (?:the |a )?(?:message|body|text)|message|body|that)\b\s*[:,]?\s*(?<v>${QUOTED}|${REST})`, "i");
const SUBJECT = new RegExp(String.raw`[\s,]*\b(?:(?:with|and) )?(?:the |a )?(?:subject|about|regarding)\b(?: line)?(?:\s+is)?\s*[:,]?\s*(?<v>${QUOTED}|[^;\n]+?(?=\s*(?:[,;\n]|$)|\s+(?:and|with) (?:the |a )?(?:message|body|text)\b|\s+saying\b|\s+to\s+\S+@))`, "i");
const PROBLEM = new RegExp(String.raw`^[\s,]*(?:(?:about|regarding|because|saying(?: that)?|that|for|with|on|as)\b)?\s*[:,-]?\s*(?<v>${QUOTED}|${REST})`, "i");
const MARK = 0xe100;
const MARKS = /[\s,]*[\ue100-\ue1ff]/g;
const unquote = (s: string): string => s.trim().replace(/^["“'](.*)["”']$/s, "$1").trim();
const BREAK = /(?:^|[;\n]|[.,]?\s+(?:and then|then|after that|and)\s+)/gi;

export interface FreeText { readonly text: string; readonly values: readonly { readonly name: string; readonly value: string }[] }

/** Moves email bodies, subjects and problem descriptions out of the request before anything else reads it. */
export function takeFreeText(input: string): FreeText {
  const values: { name: string; value: string }[] = [];
  // "Email asha@example.com": here "email" is the verb, not the name of a detail.
  let text = input.replace(/(^|[;\n]\s*|\b(?:and|then|please|kindly|can you|could you|i want to|i need to)\s+)e?-?mail\s+(?:to\s+)?(?=[^\s@]+@)/gi, "$1send an email to ");
  const take = (from: number, r: RegExp, name: string): void => {
    const tail = text.slice(from), m = r.exec(tail);
    const v = unquote(m?.groups?.["v"] ?? "");
    if (!m || v === "" || values.length > 200) return;
    values.push({ name, value: v });
    text = text.slice(0, from) + tail.slice(0, m.index) + `, ${String.fromCharCode(MARK + values.length - 1)}` + tail.slice(m.index + m[0].length);
  };
  // From the last task to the first, so that earlier positions stay valid.
  for (const at of [...text.matchAll(BREAK)].map((m) => m.index + m[0].length).reverse()) {
    const tail = text.slice(at), op = everydayOperation(tail);
    if (op === "SEND_EMAIL" || op === "OPEN_DRAFT") {
      const start = at + ((op === "SEND_EMAIL" ? MAIL : DRAFT).exec(tail)?.[0].length ?? 0);
      // A word inside the message must not be read as the subject.
      take(start, BODY, "message");
      const mark = text.indexOf(String.fromCharCode(MARK + values.length - 1), start);
      const s = SUBJECT.exec(text.slice(start));
      if (s && (mark < 0 || start + s.index < mark || !/[\ue100-\ue1ff]/.test(s[0]))) take(start, SUBJECT, "subject");
    } else if (op === "OPEN_TICKET") {
      const start = at + (TICKET.exec(tail)?.[0].length ?? 0);
      const who = /^\s+(?:with|to|at)\s+(?:(?!about\b|because\b|regarding\b)\S+\s*){1,4}?(?=\s*(?:about|because|regarding|saying|that|:)(?:\s|$))/i.exec(text.slice(start));
      take(start + (who?.[0].length ?? 0), PROBLEM, "description");
    }
  }
  return { text, values };
}

// ---- dates and times

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
export const MONTH = String.raw`(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)`;
const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const two = (n: number): string => String(n).padStart(2, "0");
const isoDay = (d: Date): string => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;

export interface When { readonly date: string | null; readonly time: string | null; readonly endTime: string | null; readonly rest: string; readonly question: string | null }

/** Reads a date and time. Anything with two meanings becomes a question, never a guess. */
export function readWhen(input: string, now: Date, anyDay = false): When {
  let rest = input, question: string | null = null, date: string | null = null, time: string | null = null, endTime: string | null = null;
  const cut = (r: RegExp): RegExpExecArray | null => { const m = r.exec(rest); if (m) rest = `${rest.slice(0, m.index)} ${rest.slice(m.index + m[0].length)}`; return m; };
  const day = (offset: number): string => isoDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset));
  const exact = (y: number | null, m: number, d: number): void => {
    let year = y ?? now.getFullYear();
    let x = new Date(year, m - 1, d);
    // A site can have its own "today", so the nearest such day is meant.
    if (y === null && isoDay(x) < day(anyDay ? -183 : 0)) x = new Date(++year, m - 1, d);
    if (x.getMonth() !== m - 1 || x.getDate() !== d) question = "That date does not exist. Which day is it?";
    else if (!anyDay && isoDay(x) < day(0)) question = "That date has passed. Which day is it?";
    else date = isoDay(x);
  };
  let m: RegExpExecArray | null;
  const ON = String.raw`(?:\bon\s+)?(?:\bthe\s+)?`;
  if ((m = cut(/(?:\bon\s+)?\b(\d{4})-(\d{1,2})-(\d{1,2})\b/i))) exact(Number(m[1]), Number(m[2]), Number(m[3]));
  else if ((m = cut(/(?:\bon\s+)?\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\b/i))) {
    const a = Number(m[1]), b = Number(m[2]);
    if (a <= 12 && b <= 12 && a !== b) question = `Is "${m[0].replace(/^on\s+/i, "").trim()}" day or month first? Write the month as a word.`;
    else exact(Number(m[3]), a > 12 ? b : a, a > 12 ? a : b);
  } else if ((m = cut(new RegExp(String.raw`${ON}\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(${MONTH})\b\.?(?:,?\s+(\d{4}))?`, "i")))) exact(m[3] ? Number(m[3]) : null, MONTHS.indexOf(m[2]!.slice(0, 3).toLowerCase()) + 1, Number(m[1]));
  else if ((m = cut(new RegExp(String.raw`${ON}\b(${MONTH})\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b(?!\s*(?::|am\b|pm\b))(?:,?\s+(\d{4}))?`, "i")))) exact(m[3] ? Number(m[3]) : null, MONTHS.indexOf(m[1]!.slice(0, 3).toLowerCase()) + 1, Number(m[2]));
  else if (cut(/\bday after tomorrow\b/i)) date = day(2);
  else if (cut(/\btomorrow\b/i)) date = day(1);
  else if (cut(/\btoday\b/i)) date = day(0);
  else if (/\btonight\b/i.test(rest)) date = day(0);
  else if ((m = cut(new RegExp(String.raw`(?:\bon\s+)?(?:\b(next|this|coming)\s+)?\b(${DAYS.join("|")})\b`, "i")))) {
    const ahead = (DAYS.indexOf(m[2]!.toLowerCase()) - now.getDay() + 7) % 7 || 7;
    // "Next Friday" can mean this week or the week after.
    if (/next/i.test(m[1] ?? "") && ahead < 7) question = `Which date is "${m[0].replace(/^on\s+/i, "").trim()}": ${day(ahead)} or ${day(ahead + 7)}?`;
    else date = day(ahead);
  }
  const part = /\b(?:in the |this )?(morning|afternoon|evening)\b|\b(?:at )?(?:night|tonight)\b/i.exec(rest)?.[0].toLowerCase() ?? "";
  const half = part === "" ? "" : /morning/.test(part) ? "am" : "pm";
  if (part) cut(/\b(?:in the |this )?(?:morning|afternoon|evening)\b|\b(?:at )?(?:night|tonight)\b/i);
  const clock = (h: string, min: string | undefined, ap: string): number | null => {
    const hour = Number(h), mins = Number(min ?? 0);
    if (hour > 23 || mins > 59) return null;
    if (hour > 12 || hour === 0) return hour * 60 + mins;
    const p = ap.toLowerCase() || half;
    return p ? ((hour % 12) + (p === "pm" ? 12 : 0)) * 60 + mins : null;
  };
  const show = (n: number): string => `${two(Math.floor(n / 60))}:${two(n % 60)}`;
  let from: number | null = null;
  const T = String.raw`(\d{1,2})(?::(\d{2}))?\s*(am|pm)?`;
  if ((m = cut(new RegExp(String.raw`\b(?:from|between)\s+${T}\s*(?:-|–|to|and|until|till)\s*${T}\b`, "i")) ?? cut(new RegExp(String.raw`(?:\bat\s+)?\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:-|–|to|until|till)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b`, "i")))) {
    const end = clock(m[4]!, m[5], m[6] ?? "");
    from = clock(m[1]!, m[2], m[3] ?? m[6] ?? "");
    if (from !== null && end !== null && from >= end && !m[3]) from = clock(m[1]!, m[2], "am");
    if (from === null || end === null || from >= end) { from = null; question ??= `Which times are "${m[0].trim()}"? Write am or pm.`; } else endTime = show(end);
  } else if (cut(/(?:\bat\s+)?\bnoon\b/i)) from = 720;
  else if ((m = cut(/(?:\b(?:at|by)\s+|@\s*)?\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i) ?? cut(/\b(\d{1,2}):(\d{2})\b/) ?? cut(/(?:\bat\s+|@\s*)(\d{1,2})(?::(\d{2}))?\b/i))) {
    from = clock(m[1]!, m[2], m[3] ?? "");
    if (from === null) question ??= `Is ${m[1]}${m[2] ? `:${m[2]}` : ""} in the morning or the evening? Write am or pm.`;
  }
  if (from !== null) {
    time = show(from);
    if ((m = cut(/\bfor\s+(half an|an?|\d+(?:\.5)?)\s*[- ]?(hours?|hrs?|minutes?|mins?)\b/i)) && !endTime) {
      const n = /half/i.test(m[1]!) ? 0.5 : /^an?$/i.test(m[1]!) ? 1 : Number(m[1]);
      const end = from + Math.round(n * (/^h/i.test(m[2]!) ? 60 : 1));
      if (end < 1440) endTime = show(end);
    }
  }
  return { date, time, endTime, rest: rest.replace(/\bat\s*$/i, "").replace(/\s{2,}/g, " ").replace(/\s+([,.])/g, "$1").trim(), question };
}

// ---- one clause to one goal

const LEAD = /^\W*(?:(?:a|an|the|my|our|for|to|of|on|from|with|it|this|me|out|new)\b\s*)+/i;
const TAIL = /(?:[\s,.;:?!-]|\b(?:with|and|for|to|on|at|of|about|by|my|the)\b)+$/i;
const tidy = (s: string): string => { let t = s.replace(/\s+/g, " ").trim(); for (let p = ""; p !== t;) { p = t; t = t.replace(LEAD, "").replace(TAIL, ""); } return t.slice(0, 100); };
const AMOUNT = /(?:\b(?:for|of|with|by|worth)\s+)?(?:\b(?:the|a)\s+)?(?:(?:₹|\brs\.?|\binr\b)\s*(\d[\d,]*(?:\.\d{1,2})?)|\b(\d[\d,]*(?:\.\d{1,2})?)\s*(?:rupees\b|rs\b|inr\b|\/-)|(?<=\b(?:for|of|with|by|worth|the|a)\s+)(\d{2,5}))(?:\s*(?:plan|pack|recharge))?(?![\d-])/i;

export interface EverydayGoal { readonly operation: Operation; readonly resource: string; readonly params: Record<string, string> }
export type EverydayResult = { readonly goal: EverydayGoal } | { readonly question: string };

export function everydayGoal(op: Everyday, clause: string, free: FreeText, found: Readonly<Record<string, string>>, now: Date): EverydayResult {
  const params: Record<string, string> = {};
  for (const ch of clause.match(/[\ue100-\ue1ff]/g) ?? []) { const v = free.values[ch.charCodeAt(0) - MARK]; if (v) params[v.name] ??= v.value; }
  const text = clause.replace(MARKS, "").trim();
  const emails = Object.entries(found).filter(([k]) => /^email\d*$/.test(k)).map(([, v]) => v);
  const others = Object.fromEntries(Object.entries(found).filter(([k]) => !/^email\d*$/.test(k)));
  const names = Object.entries(found).filter(([k]) => /^fullName\d*$/.test(k)).map(([, v]) => v);
  const goal = (resource: string, extra: Record<string, string> = {}): EverydayResult => ({ goal: { operation: op, resource, params: { ...extra, ...params } } });

  if (op === "SEND_EMAIL" || op === "OPEN_DRAFT") {
    if (emails.length > 0) params["to"] = emails.join(", ");
    if (op === "SEND_EMAIL") {
      if (!params["to"]) return { question: "Which email address should it go to?" };
      if (!params["message"] && !params["subject"]) return { question: "What should the email say?" };
    }
    return goal("email");
  }
  if (op === "CREATE_EVENT") {
    const w = readWhen(text, now);
    const about = /\b(?:about|called|titled|named|regarding|to discuss|for)\s+(?=\S)(.+)$/i.exec(w.rest);
    const thing = tidy(w.rest.slice(0, about?.index ?? undefined).replace(new RegExp(START, "i"), "").replace(/^\W*(?:schedule|set ?up|create|arrange|organi[sz]e|add|put|save|block|fix|book|invite)\b/i, "").replace(/\b(?:to|on|in)\s+(?:my |the )?(?:google |outlook )?calendar\b/i, " ").replace(/\bfor\s*$/i, ""));
    const title = tidy(about?.[1]?.replace(/\b(?:to|on|in)\s+(?:my |the )?(?:google |outlook )?calendar\b/i, " ") ?? "") || thing || "meeting";
    if (w.question) return { question: w.question };
    if (!w.date) return { question: `Which day is the ${thing || "event"}?` };
    if (!w.time && /\b(?:meeting|call)\b/i.test(text)) return { question: `What time is the ${thing || "meeting"}? Write am or pm.` };
    params["title"] = names.length > 0 ? `${title} with ${names.join(", ")}` : title;
    params["date"] = w.date;
    if (w.time) params["time"] = w.time;
    if (w.endTime) params["endTime"] = w.endTime;
    if (emails.length > 0) params["guests"] = emails.join(", ");
    return goal(`${title} on ${w.date}${w.time ? ` at ${w.time}` : ""}`);
  }
  if (op === "OPEN_TICKET") {
    const d = params["description"];
    if (!d) return { question: "What is the problem? Say, for example, “raise a ticket about a late delivery”." };
    params["subject"] = d.length <= 80 ? d : `${d.slice(0, 79)}…`;
    const who = tidy(/\b(?:with|to|at)\s+(.+)$/i.exec(text)?.[1] ?? "");
    return goal(who ? `support ticket with ${who}` : "support ticket", { ...others, ...(emails[0] ? { email: emails[0] } : {}) });
  }
  if (op === "PAY_BILL") {
    const m = AMOUNT.exec(text);
    const amount = m?.[1] ?? m?.[2] ?? m?.[3];
    if (amount) params["amount"] = amount.replace(/,/g, "");
    const plain = m ? `${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}` : text;
    const recharge = /\b(?:recharge|top ?-?up)\b/i.test(text);
    const what = tidy(plain.replace(new RegExp(START, "i"), "").replace(/^\W*(?:recharge|top ?-?up|do|make|get|pay|clear|settle)\b/i, "").replace(/\b(?:recharge|top ?-?up|number|online)\b/gi, " "));
    if (!recharge && /^(?:bills?)?$/i.test(what)) return { question: "Which bill: electricity, water, gas, broadband, phone or another one?" };
    if (recharge && what === "" && !others["phone"]) return { question: "Which number or account should be recharged?" };
    return goal(recharge ? `${what || "mobile"} recharge` : what, others);
  }
  const what = tidy(text.replace(new RegExp(START, "i"), "").replace(/^\W*(?:cancel|end|stop|terminate|discontinue|turn off|unsubscribe(?:\s+me)?)\b/i, "")
    .replace(/\b(?:because|since|before|right now|now|today|immediately|as soon as)\b.*$/i, "").replace(/\b(?:subscription|membership|(?:free )?trial|auto-?renew(?:al)?|autopay|plan|newsletters?|emails?)\b/gi, " "));
  return what === "" ? { question: "Which subscription should be cancelled?" } : goal(what, { ...others, ...(emails[0] ? { email: emails[0] } : {}) });
}
