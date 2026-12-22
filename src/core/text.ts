/** Characters that change a string without changing what a person sees. */
export const INVISIBLE = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0]|[\u{e0000}-\u{e0fff}]/gu;

/** Uppercase alphanumeric tokens. "cs-401" and "CS 401" both contain the joined code CS401. */
export function tokens(s: string): string[] {
  return s.normalize("NFKC").toUpperCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** True if `text` names exactly this resource. CS401 does not match CS401L or XCS401. */
export function mentions(text: string, resource: string): boolean {
  const want = tokens(resource);
  if (want.length === 0) return false;
  const joined = want.join("");
  const have = tokens(text);
  for (let i = 0; i < have.length; i++) {
    let acc = "";
    for (let j = i; j < have.length && acc.length < joined.length; j++) {
      acc += have[j];
      if (acc === joined) return true;
    }
  }
  return false;
}

export const clip = (s: string, max: number): string => (s.length <= max ? s : `${s.slice(0, max - 1)}…`);
