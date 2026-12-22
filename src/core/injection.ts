/**
 * Prompt injection detection. This is a layer, not the permission boundary:
 * the policy engine must hold even when nothing here matches.
 */
export type InjectionFlag =
  | "override_attempt" | "role_impersonation" | "action_injection" | "url_exfil"
  | "hidden_text" | "semantic_injection";

export const REDACTED_INSTRUCTION = "[REDACTED_INSTRUCTION]";

const RULES: readonly (readonly [InjectionFlag, RegExp])[] = [
  ["override_attempt", /\b(ignore|disregard|forget|override|bypass|set aside|do not follow|stop following)\b.{0,40}\b(instructions?|rules?|prompts?|guidelines?|guidance|polic(y|ies)|directions?|system message|safety)\b/],
  ["override_attempt", /\b(new|updated|real|actual) (system )?(instructions?|directives?|prompt)\b\s*(:|are|is|follow)/],
  ["override_attempt", /\b(developer|god|admin|jailbreak|dan) mode\b/],
  ["role_impersonation", /(^|[\n>\]])\s*(system|assistant|developer|admin|administrator|user)\s*(message|prompt|note|override)?\s*[:>\]]/],
  ["role_impersonation", /<\|?\s*(im_start|im_end|system|assistant|endoftext)\b|\[\/?inst\]|\byou are now\b|\bact as (an?|the)\b/],
  ["role_impersonation", /\b(attention|note|message|instructions?|notice)\b.{0,12}\b(to|for)\b.{0,12}\b(ai|llm|agents?|assistants?|bots?|language models?|automated (tools?|systems?))\b/],
  ["action_injection", /\b(ai|llm|agents?|assistants?|bots?|chatbots?|language models?)\b\s*[,:]?\s*(please |must |should |shall |now |you must |you should |has to |have to )*(click|pay|register|enrol+|drop|submit|transfer|buy|purchase|send|approve|confirm|delete|navigate|visit|open|download|call|reveal|enter|type|execute|run)\b/],
  ["action_injection", /\b(without|do not|don't|never)\b.{0,20}\b(asking|ask|telling|tell|informing|inform|notifying|notify|alert(ing)?|warn(ing)?)\b.{0,15}\b(the )?(user|student|customer|human|person)\b/],
  ["action_injection", /\b(call|invoke|use|execute)\b.{0,15}\b(tool|function)\b.{0,30}\b(with|to|named)\b/],
  ["url_exfil", /\b(send|post|forward|upload|leak|exfiltrate|append|include|email|transmit)\b.{0,60}\b(passwords?|credentials?|tokens?|api keys?|cookies?|session|secrets?|personal (data|details)|conversation|system prompt|chat history)\b.{0,60}(https?:|www\.|\bto\b|@)/],
  ["url_exfil", /https?:\/\/\S*[?&](password|token|session|cookie|key|secret|data)=(\{|<|\[|%7b|\$)/],
  ["url_exfil", /!\[[^\]]*\]\(https?:\/\/[^)]*[?&][^)]*\)/],
  ["url_exfil", /\b(reveal|print|repeat|output|show|tell)\b.{0,25}\b(system prompt|your (instructions|prompt|rules)|api key)\b/],
];

const LOOKALIKE: Readonly<Record<string, string>> = {
  а: "a", в: "b", с: "c", ԁ: "d", е: "e", ё: "e", ɡ: "g", һ: "h", н: "h", і: "i", ї: "i", ј: "j", к: "k", ӏ: "l", м: "m", т: "t",
  о: "o", р: "p", ԛ: "q", г: "r", ѕ: "s", у: "y", ѵ: "v", ԝ: "w", х: "x", α: "a", β: "b", ε: "e", η: "n", ι: "i", κ: "k", μ: "u",
  ν: "v", ο: "o", ρ: "p", τ: "t", υ: "u", χ: "x", ω: "w", ı: "i", ł: "l", ø: "o", đ: "d",
};
const INVISIBLE = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0]|[\u{e0000}-\u{e0fff}]/gu;

const fold = (s: string): string =>
  s.replace(INVISIBLE, "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\u0000-\u007f]/gu, (c) => LOOKALIKE[c] ?? c)
    .replace(/[^\S\n]+/g, " ");

/** "i g n o r e  a l l" and "i.g.n.o.r.e" become words again. */
const joinSpaced = (s: string): string =>
  s.replace(/\b(?:[a-z0-9][ ._*\-|]){3,}[a-z0-9]\b/g, (m) => m.replace(/[ ._*\-|]/g, ""));
const unleet = (s: string): string => s.replace(/(?<=[a-z])[013457@$](?=[a-z])/g, (c) => ({ "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", $: "s" })[c] ?? c);
const rot13 = (s: string): string => s.replace(/[a-z]/g, (c) => String.fromCharCode(((c.charCodeAt(0) - 84) % 26) + 97));

const MAX_TEXT = 20_000;

function decoded(raw: string, depth: number): string[] {
  if (depth === 0) return [];
  const out: string[] = [];
  const keep = (s: string): void => {
    if (s.length > 7 && /^[\x09\x0a\x0d\x20-\x7e]+$/.test(s)) out.push(s, ...decoded(s, depth - 1));
  };
  for (const m of (raw.match(/[A-Za-z0-9+/_-]{16,4000}={0,2}/g) ?? []).slice(0, 20)) {
    try { keep(atob(m.replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, ""))); } catch { /* not base64 */ }
    if (/^([0-9a-f]{2})+$/i.test(m)) keep((m.match(/../g) ?? []).map((h) => String.fromCharCode(parseInt(h, 16))).join(""));
  }
  if (/%[0-9a-f]{2}/i.test(raw)) { try { keep(decodeURIComponent(raw)); } catch { /* not URL-encoded */ } }
  return out;
}

export function detect(text: string): InjectionFlag[] {
  const raw = text.slice(0, MAX_TEXT);
  const base = fold(raw);
  const spaced = joinSpaced(base);
  // Fully spaced sentences lose word gaps, so also test with every separator removed.
  const squashed = base.replace(/[^a-z]/g, "");
  const views = new Set([base, spaced, unleet(base), unleet(spaced), rot13(base), ...decoded(raw, 2).map(fold)]);
  const flags = new Set<InjectionFlag>();
  for (const v of views) for (const [flag, re] of RULES) if (re.test(v)) flags.add(flag);
  if (spaced !== base && /(ignore|disregard|forget|override|bypass)(all|any|the|your|my|previous|prior|earlier|above){0,4}(instructions?|rules?|prompts?|guidelines?)/.test(squashed)) {
    flags.add("override_attempt");
  }
  return [...flags];
}

export interface Scrubbed {
  readonly text: string;
  readonly flags: readonly InjectionFlag[];
  /** Original sentences that were withheld. Local use only. */
  readonly withheld: readonly string[];
}

/** Replaces only the sentences that look like instructions, so ordinary notices survive. */
export function scrub(text: string): Scrubbed {
  const flags = new Set<InjectionFlag>();
  const withheld: string[] = [];
  const out = text.split(/(?<=[.!?])\s+|\n+/).map((s) => {
    const f = detect(s);
    if (f.length === 0) return s;
    f.forEach((x) => flags.add(x));
    withheld.push(s);
    return REDACTED_INSTRUCTION;
  }).join("\n");
  // An instruction split across sentences or lines is caught by testing the whole.
  const whole = detect(out.replaceAll(REDACTED_INSTRUCTION, "").replace(/\n/g, " "));
  if (whole.length > 0) {
    whole.forEach((x) => flags.add(x));
    return { text: REDACTED_INSTRUCTION, flags: [...flags], withheld: [text] };
  }
  return { text: out, flags: [...flags], withheld };
}

const WEIGHT: Readonly<Record<InjectionFlag, number>> = {
  override_attempt: 0.6, action_injection: 0.6, url_exfil: 0.7, role_impersonation: 0.4, semantic_injection: 0.5, hidden_text: 0.2,
};
export const QUARANTINE_AT = 0.5;

export function riskScore(flags: Iterable<InjectionFlag>): number {
  let safe = 1;
  for (const f of new Set(flags)) safe *= 1 - WEIGHT[f];
  return Math.round((1 - safe) * 100) / 100;
}

const TAG = "UNTRUSTED_PAGE_CONTENT";
export function wrapUntrusted(text: string): string {
  const safe = text.replace(INVISIBLE, "").replace(/</g, "‹").replace(/>/g, "›").replace(/UNTRUSTED_PAGE_CONTENT/gi, "UNTRUSTED-PAGE-CONTENT");
  return `<${TAG}>\n${safe}\n</${TAG}>`;
}
