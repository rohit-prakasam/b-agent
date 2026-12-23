import { INVISIBLE } from "./text.js";

export const REDACTED_PII = "[REDACTED_PII]";
export class RedactionFailed extends Error { constructor() { super("The final scan found private data"); } }

const luhn = (d: string): boolean => {
  let sum = 0;
  for (let i = 0; i < d.length; i++) {
    let n = Number(d[d.length - 1 - i]);
    if (i % 2 === 1) { n *= 2; if (n > 9) n -= 9; }
    sum += n;
  }
  return sum % 10 === 0;
};

const FORMATS: readonly (readonly [RegExp, ((m: string) => boolean)?])[] = [
  [/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/giu],
  [/\b[\w.-]{3,}@[a-z]{3,}\b/gi],
  [/\b[A-Z]{4}0[A-Z0-9]{6}\b/g],
  [/\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/g],
  [/\b(?:sk|pk|rk|ghp|gho|xox[bap]|AIza|AKIA)[-_A-Za-z0-9]{12,}/g],
  [/\b(?:password|passcode|pwd|pin|otp|cvv|cvc|secret|token|api[ _-]?key)\b\s*(?:is|[:=])\s*\S+/gi],
  [/\b(?:roll|reg(?:istration)?|student|enrol?lment|admission|account|a\/c|passport|aadhaar|pan|ssn|employee)\s*(?:no|number|id|#)?\.?\s*[:#-]\s*[A-Z0-9][A-Z0-9/-]{3,}/gi],
  [/\b[A-Z]{5}\d{4}[A-Z]\b/g],
  [/\b\d{3}-\d{2}-\d{4}\b/g],
  [/\b(?:\d[ -]?){12,18}\d\b/g, (m) => { const d = m.replace(/\D/g, ""); return d.length === 12 || luhn(d); }],
  [/(?<![\w.])\+?\d[\d ()-]{8,16}\d(?![\w.])/g, (m) => { const n = m.replace(/\D/g, "").length; return n >= 10 && n <= 15; }],
];

const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function knownPattern(v: string): RegExp | null {
  const core = v.normalize("NFKC").trim();
  if (core.replace(/[^\p{L}\p{N}]/gu, "").length < 3) return null;
  return new RegExp([...core].map((c) => (/\s/.test(c) ? "\\s+" : `${esc(c)}[\\s-]?`)).join(""), "giu");
}

function apply(text: string, known: readonly string[]): string {
  let out = text.replace(INVISIBLE, "").normalize("NFKC");
  for (const v of [...known].sort((a, b) => b.length - a.length)) {
    const re = knownPattern(v);
    if (re) out = out.replace(re, `${REDACTED_PII} `);
  }
  for (const [re, ok] of FORMATS) out = out.replace(re, (m) => (!ok || ok(m) ? REDACTED_PII : m));
  return out;
}

/** Removes the user's own values and anything with a private format. */
export function redact(text: string, known: readonly string[]): string {
  return apply(apply(text, known), known);
}

/** Last check on the exact text about to leave the device. Fails closed. */
export function assertClean(text: string, known: readonly string[]): void {
  const body = text.replace(INVISIBLE, "").normalize("NFKC");
  for (const v of known) {
    const re = knownPattern(v);
    if (re?.test(body)) throw new RedactionFailed();
  }
  for (const [re, ok] of FORMATS) for (const m of body.matchAll(re)) if (!m[0].includes(REDACTED_PII) && (!ok || ok(m[0]))) throw new RedactionFailed();
}
