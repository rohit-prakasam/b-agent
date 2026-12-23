import { readWish } from "./shop.js";
import { leaveValues } from "./leave.js";
import { everydayGoal, everydayOperation, takeFreeText } from "./everyday.js";
import { takePrivate } from "./request-privacy.js";
import type { Goal, Operation } from "./types.js";

export interface ParsedRequest {
  readonly goals: readonly Goal[];
  /** Request text without secrets. */
  readonly text: string;
  readonly secretsRemoved: number;
  readonly questions: readonly string[];
  /** Names of personal details that were moved out of the task text. The model never sees their values. */
  readonly kept: readonly string[];
}

const SECRET = /\b(password|passcode|pwd|pass|otp|pin(?! ?code)|cvv)\b(\s*(?:is|[:=])\s*|\s+)(["']?)([^\s"',;]+)\3/gi;
const CODE = /\b[A-Z]{2,5}[- ]?\d{3,4}[A-Z]?\b/gi;
const CLAUSE = /\s*(?:;|\n|(?<!\b(?:dr|mr|mrs|ms|st|no|rs))\.\s+|,?\s+(?:and then|then|and also|after that)\s+|,?\s+and\s+(?=(?:register|enrol|drop|withdraw|pay|submit|apply|download|check|show|read|find|add|buy|book|update|open|cancel|unsubscribe|send|schedule|raise|recharge)\b))\s*/i;

const OPS: readonly (readonly [Operation, RegExp])[] = [
  ["DROP_COURSE", /\b(drop|withdraw from|unenrol+)\b/i],
  ["PAY_FEE", /\bpay\b.*\b(fees?|dues?|tuition|fine)\b/i],
  ["SUBMIT_LEAVE", /\b(apply|submit|request)\b.*\bleave\b/i],
  ["DOWNLOAD", /\bdownload\b/i],
  ["UPDATE_PROFILE", /\b(update|change|edit)\b.*\b(profile|phone|address|email|details)\b/i],
  ["OPEN_DRAFT", /\b(draft|write|compose)\b.*\b(mail|email|message|event)\b/i],
  ["REACH_PAYMENT", /\b(buy|order|purchase|book|checkout|check out)\b/i],
  ["SELECT_ITEM", /\b(add|put)\b.*\b(cart|bag|basket)\b/i],
  ["REGISTER_COURSE", /\b(register|enrol+)\b.*\b[A-Z]{2,5}[- ]?\d{3,4}/i],
  ["SUBMIT_FORM", /\b(fill|submit|register|sign up|apply|complete)\b/i],
  ["READ", /\b(show|check|read|find|list|what|which|when|how|see|tell|look|compare|search|is|are|get|give|suggest|recommend)\b/i],
];
/** "any open elective without a clash": the item is chosen on the site and shown before the final button. */
const ANY_COURSE = /\b(?:register|enrol+)\b.*\b(?:any|an?|some|one|suitable)\s+(?:[\w-]+\s+){0,4}?(?:electives?|courses?|subjects?)\b/i;
/** Words of such a request that the search handles itself. Every other word must appear on the item's page. */
const HANDLED = /^(please|kindly|can|could|would|like|want|need|you|i|me|my|the|a|an|any|some|one|suitable|open|available|free|elective|electives|course|courses|subject|subjects|register|enrol|enroll|for|in|into|to|of|on|at|from|that|which|who|with|without|has|have|having|is|are|it|and|but|not|no|does|do|doesn|don|t|s|clash|clashes|clashing|conflict|conflicts|conflicting|overlap|overlaps|fit|fits|fitting|suits|match|matches|existing|current|timetable|time|table|schedule|classes|class|seat|seats|left|still|vacancy|vacancies|this|semester|find|choose|pick|there|if|other|first)$/i;
export const isOpenChoice = (g: Pick<Goal, "operation" | "resource">): boolean => g.operation === "REGISTER_COURSE" && !/^[A-Z]{2,5}\d{3,4}[A-Z]?$/.test(g.resource);
const FILLER = /^\W*(please|kindly|can you|could you|i want to|i need to|help me( to)?|me|the|a|an|my|for|to|in|into|of|on(?!-)|from)\b\s*/i;

function resourceOf(clause: string, op: Operation): string {
  const code = clause.match(CODE);
  if (code && (op === "REGISTER_COURSE" || op === "DROP_COURSE" || op === "READ")) return (code[0] as string).toUpperCase().replace(/[- ]/g, "");
  let s = clause.replace(/^.*?\b(?:register|enrol+|drop|withdraw|pay|submit|apply|download|update|change|edit|draft|write|compose|buy|order|purchase|book|checkout|add|put|fill|complete|show|check|read|find|list|search|tell|see|get|look|give|suggest|recommend)\b/i, "")
    .replace(/\b(?:to|in|into) (?:my |the |your )?(?:cart|bag|basket)\b.*/i, "").replace(/\bwith\s+\w+\s*(?:=|:|is)\s.*/i, "").trim();
  for (let p = ""; p !== s;) { p = s; s = s.replace(FILLER, ""); }
  return s.replace(/(?:[\s,.?!]|\b(?:with|and|for|to)\b)+$/i, "").slice(0, 120);
}

/** Values the user states in the request: "with name: Asha, phone = 123". */
function paramsOf(clause: string): { params: Record<string, string>; rest: string } {
  const out: Record<string, string> = {};
  let rest = clause;
  // A colon inside a title, such as "Avengers: Doomsday", is not a value.
  for (const m of clause.matchAll(/(?:[,;]|\bwith\b|\band\b)\s*([a-z][a-z ]{1,24}?)\s*[:=]\s*("[^"]+"|'[^']+'|[^,;]+?(?=\s*(?:[,;]|$|\band\s+[a-z][a-z ]{1,24}?\s*[:=])))/gi)) {
    const words = (m[1] as string).trim().toLowerCase().split(/\s+/).filter((w) => !/^(with|and|my|the|for|use|as)$/.test(w));
    if (words.length === 0) continue;
    const key = words.map((w, i) => (i === 0 ? w : w[0]?.toUpperCase() + w.slice(1))).join("");
    out[key] = (m[2] as string).trim().replace(/^["']|["'.]$/g, "");
    rest = rest.replace(m[0], " ");
  }
  return { params: out, rest: rest.trim() };
}

/**
 * Turns the user's request into locked goals. This runs locally and never reads
 * page text. The user confirms the result before the run starts.
 */
export function parseRequest(input: string, now: Date = new Date()): ParsedRequest {
  let secretsRemoved = 0;
  const text = input.replace(SECRET, (_m, name: string) => { secretsRemoved++; return `${name} [removed]`; }).trim();
  const goals: Goal[] = [];
  const questions: string[] = [];
  const free = takeFreeText(text.replace(/\b([ap])\.\s?m\b\.?/gi, "$1m"));
  const found = takePrivate(free.text);
  const kept = new Set<string>();
  let mails = 0;
  for (const clause of found.text.split(CLAUSE).map((s) => s.trim()).filter(Boolean)) {
    if (/^(log ?in|sign ?in)\b/i.test(clause) || /^\W*(password|username|user|otp)\b/i.test(clause)) continue;
    const everyday = everydayOperation(clause);
    if (everyday) {
      const made = everydayGoal(everyday, clause, free, found.values, now);
      if ("question" in made) { questions.push(made.question); continue; }
      // Two emails in one request could each go to the other's address.
      if ("to" in made.goal.params && ++mails > 1) { questions.push("Ask for one email at a time."); continue; }
      Object.keys(made.goal.params).filter((k) => k !== "date" && k !== "time" && k !== "endTime" && k !== "amount").forEach((k) => kept.add(k));
      goals.push({ goalId: `g${goals.length + 1}`, constraints: [], dependsOn: [], ...made.goal });
      continue;
    }
    Object.keys(found.values).forEach((k) => kept.add(k));
    const open = ANY_COURSE.test(clause) && !new RegExp(CODE.source, "i").test(clause) && !/\b(drop|withdraw|form)\b/i.test(clause);
    const op = open ? "REGISTER_COURSE" as const : OPS.find(([, re]) => re.test(clause))?.[0];
    // "best discounts on mobile under 25k": the site is searched, and its own prices are compared.
    const asked = op === undefined || op === "READ" || op === "REACH_PAYMENT" || op === "SELECT_ITEM" ? readWish(clause) : null;
    // "Buy a Sony WH-1000XM5 under 25000" names the product. "Buy the best phone" does not.
    const wish = asked && (op === "REACH_PAYMENT" || op === "SELECT_ITEM") && asked.order === "" && (/\d/.test(asked.terms) || asked.terms.includes(" ")) ? null : asked;
    if (wish) {
      if (wish.terms === "" || /^(one|ones|it|that|them|this)$/i.test(wish.terms)) { questions.push("What should be searched for? For example: “best discounts on mobile under 25000”."); continue; }
      // Which product to buy is the user's decision.
      if (op === "REACH_PAYMENT" || op === "SELECT_ITEM") { questions.push(`Which one exactly? First ask “show ${clause.replace(/^.*?\b(?:buy|order|purchase|book|checkout|check out|add|put)\b\s*/i, "").slice(0, 80)}”. Then ask “buy” with the exact name from the list.`); continue; }
      goals.push({ goalId: `g${goals.length + 1}`, operation: "READ", resource: resourceOf(clause, "READ") || clause.slice(0, 120), constraints: [], dependsOn: [], params: { search: wish.terms } });
      continue;
    }
    if (!op) { questions.push(`What should happen with "${clause.slice(0, 80)}"?`); continue; }
    const codes = op === "REGISTER_COURSE" || op === "DROP_COURSE" ? [...new Set((clause.match(CODE) ?? []).map((c) => c.toUpperCase().replace(/[- ]/g, "")))] : [];
    const alternatives = codes.length > 1 && /\bor\b|\bif\b/i.test(clause);
    if (alternatives) { questions.push(`Choose one course: ${codes.join(", ")}.`); continue; }
    const stated = paramsOf(clause);
    const params: Record<string, string> = { ...found.values, ...stated.params };
    if (op === "SUBMIT_LEAVE") {
      const leave = leaveValues(clause, now);
      if (leave.question) { questions.push(leave.question); continue; }
      Object.assign(params, { ...leave.values, ...stated.params });
      Object.keys(leave.values).forEach((k) => kept.add(k));
    }
    const constraints = open ? (clause.match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !HANDLED.test(w)) : [];
    for (const resource of codes.length > 0 ? codes : [resourceOf(stated.rest, op)]) {
      if (resource === "") { questions.push(`Which item is "${clause.slice(0, 80)}" about?`); continue; }
      const prev = goals[goals.length - 1];
      goals.push({ goalId: `g${goals.length + 1}`, operation: op, resource, constraints, dependsOn: prev && /^(then|after)\b/i.test(clause) ? [prev.goalId] : [], params });
    }
  }
  if (goals.length === 0 && questions.length === 0) questions.push("What should the agent do on this site?");
  return { goals, text, secretsRemoved, questions, kept: [...kept] };
}
