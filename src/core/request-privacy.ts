import { redact } from "./redact.js";

/**
 * Personal details typed in a request, moved out of the text into named values.
 * The task keeps the names (`goal.phone`) and the model never sees the values.
 *
 * Formats such as phone numbers are always found. Names have no format, so they
 * are found only by their wording. The app shows the remaining text before the start.
 */
export interface PrivateParts { readonly text: string; readonly values: Readonly<Record<string, string>> }

const CAP = String.raw`\p{Lu}[\p{L}'’-]*\.?`;
const NOT_A_NAME = String.raw`(?:New|North|South|East|West|Central|Great|Upper|Lower|San|Los|Navi|Greater|January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec|Mon|Tues?|Wed|Thur?s?|Fri|Sat|Sun|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|Christmas|Diwali|Pongal|Eid|Holi|Easter|Today|Tomorrow|Portal|Login|Form|House|Details|Name|Class|Discount|Fare|Economy|Business|First|Sleeper|AC|Mr|Mrs|Ms|Miss)\b`;
const PERSON = String.raw`(?!${NOT_A_NAME})${CAP}(?:\s+(?!${NOT_A_NAME})${CAP}){0,3}`;
const FULL = String.raw`(?!${NOT_A_NAME})${CAP}(?:\s+(?!${NOT_A_NAME})${CAP}){1,3}`;
const MORE = String.raw`(?:\s*(?:,|&|\band\b)\s*(?:(?:Mr|Mrs|Ms|Miss)\.?\s+)?${FULL})*`;
const STOP = String.raw`(?:and|in|at|on|from|to|for|with|my|phone|mobile|email|e-mail|age|aged|address|then|register|book|fill|buy|order|dob|born|number)\b`;
/** Any letter case, after wording that can only introduce a name. */
const LOOSE = String.raw`(?!${STOP})\p{L}[\p{L}'’.-]*(?:[ \t]+(?!${STOP})\p{L}[\p{L}'’.-]*){0,3}`;
const PHONE_WORD = String.raw`(?:(?:my|the|his|her|their|with|and|on|at|call|contact)\s+)*(?:(?:phone|mobile|contact|cell|whatsapp|telephone)\s*)?(?:(?:number|no\.?)\s*)?(?:(?:is|:|=)\s*)?`;

const digits = (s: string): number => s.replace(/\D/g, "").length;

type Rule = { readonly name: string; readonly re: RegExp; readonly ok?: (v: string) => boolean; readonly list?: boolean };
const RULES: readonly Rule[] = [
  { name: "email", re: /(?:(?:my|the|his|her|their|with|and)\s+)*(?:e-?mail(?:\s+(?:id|address))?\s*)?(?:(?:is|:|=)\s*)?(?<v>[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+)/giu },
  { name: "upiId", re: /(?:\b(?:my|the)\s+)?(?:\bupi(?:\s+id)?\s*)?(?:(?:is|:|=)\s*)?(?<v>\b[\w.-]{3,}@[a-z]{3,}\b)/gi },
  { name: "ifscCode", re: /(?:\bifsc(?:\s+code)?\s*)?(?:(?:is|:|=)\s*)?\b(?<v>[A-Z]{4}0[A-Z0-9]{6})\b/g },
  { name: "panNumber", re: /(?:\bpan(?:\s+(?:number|no\.?|card))?\s*)?(?:(?:is|:|=)\s*)?\b(?<v>[A-Z]{5}\d{4}[A-Z])\b/gi },
  { name: "dateOfBirth", re: /\b(?:(?:and|with|my|the|his|her)\s+)*(?:dob|date of birth|born(?: on)?|birth ?date)\s*(?:is|:|=)?\s*(?<v>\d{1,4}[-/. ](?:\d{1,2}|\p{L}{3,9})[-/. ,]+\d{2,4})/giu },
  { name: "pinCode", re: /\b(?:(?:and|with|my|the)\s+)*(?:pin ?code|postal code|zip(?: code)?)\s*(?:is|:|=)?\s*(?<v>\d{5,6}(?:-\d{4})?)\b/gi },
  { name: "consumerNumber", re: /\b(?:(?:and|with|my|the|for)\s+)*(?:consumer|ca|service connection)\s*(?:number|no\.?|id)\s*(?:is|:|=)?\s*(?<v>[A-Z0-9][A-Z0-9-]{4,24})\b/gi, ok: (v) => /\d{3}/.test(v) },
  { name: "customerId", re: /\b(?:(?:and|with|my|the|for)\s+)*(?:customer|subscriber|smart ?card)\s*(?:number|no\.?|id)\s*(?:is|:|=)?\s*(?<v>[A-Z0-9][A-Z0-9-]{4,24})\b/gi, ok: (v) => /\d{3}/.test(v) },
  { name: "vehicleNumber", re: /\b(?:(?:and|with|my|the|for|vehicle|car|bike|number|no\.?)\s+)*(?<v>[A-Z]{2}[ -]?\d{1,2}[ -]?[A-Z]{1,3}[ -]?\d{4})\b/g },
  { name: "accountNumber", re: /\b(?:(?:and|with|my|the|bank)\s+)*(?:account|a\/c)\s*(?:number|no\.?)?\s*(?:is|:|=)?\s*(?<v>\d[\d -]{6,20}\d)\b/gi },
  { name: "aadhaarNumber", re: /(?:\b(?:my|the)\s+)?(?:\baadhaar(?:\s+(?:number|no\.?|card))?\s*)?(?:(?:is|:|=)\s*)?(?<![\w.+-])(?<v>\d{4}[ -]?\d{4}[ -]?\d{4})(?![\w.-])/gi },
  { name: "phone", re: new RegExp(String.raw`(?<![\w.])${PHONE_WORD}(?<v>\+?\(?\d[\d ()-]{8,16}\d)(?![\w.]*\d)`, "gi"), ok: (v) => digits(v) >= 10 && digits(v) <= 15 && !/^\d{4}-\d{2}-\d{2}/.test(v) },
  { name: "address", re: /\b(?:(?:and|with|my|the|home|delivery|postal)\s+)*(?:address(?:\s+is)?|deliver(?:y)?(?:\s+it)?\s+to|ship(?:\s+it)?\s+to|lives?\s+at|living\s+at)\s*[:=]?\s*(?<v>(?=[^;\n]*\d)\d*[^;\n]*?)(?=\s+and\s+|;|\n|\.\s|\.?$)/gi, ok: (v) => /\d/.test(v) && /\p{L}/u.test(v) },
  { name: "fullName", re: new RegExp(String.raw`\b(?:(?:and|with|my|his|her|their|the|in|under|full|passenger|patient|guest|applicant|student)\s+)*name(?:\s+is|\s+of)?\s*[:=]?\s*(?<v>${LOOSE})`, "giu"), ok: (v) => !/^(the|a|an|this|that|is|on|field|change|check|brand|tag|badge)\b/i.test(v) },
  { name: "fullName", re: new RegExp(String.raw`\b(?:[Ii] am|[Ii]['’]m|[Tt]his is)\s+(?<v>${PERSON})`, "gu") },
  { name: "fullName", list: true, re: new RegExp(String.raw`\b(?:(?:[Ff]or|[Tt]o|[Ww]ith|[Aa]nd|[Tt]he|[Mm]y)\s+)*(?:[Pp]assengers?|[Gg]uests?|[Pp]atients?|[Tt]ravell?ers?|[Aa]pplicants?|[Cc]andidate|[Ss]tudents?|[Oo]n behalf of|[Nn]amed|[Mm]rs?\.?|[Mm]s\.?|[Mm]iss)\s*:?\s+(?<v>${PERSON}${MORE})`, "gu") },
  // "for Asha Kumar, 98765 43210": the details that follow show that this is a person.
  { name: "fullName", list: true, re: new RegExp(String.raw`\b(?:[Ff]or|[Tt]o|[Ww]ith)\s+(?<v>${PERSON}${MORE})(?=[\s,]*(?:\(|\ue000|aged?\b|\d{1,3}\s*(?:yrs?|years?)\b))`, "gu") },
];
/** Bookings and messages are made for people. A film ticket or a product is not. */
const FOR_PEOPLE = /\b(hotel|room|flight|train|bus|cab|taxi|table|appointment|check-?up|visa|leave|admission|mail|e-?mail|message|meeting|invite|event)\b/i;
const NOT_FOR_PEOPLE = /\b(movie|film|show|concert|match|buy|cart|price|compare)\b/i;
const FOR_FULL = new RegExp(String.raw`\b(?:[Ff]or|[Tt]o|[Ww]ith)\s+(?<v>${FULL}${MORE})(?=\s+(?:in|on|at|from|to|about|with|and|tomorrow|today)\b|\s*[,.;?!]|\s*$|\s*\ue000)`, "gu");
const TRAVEL = /\b(flight|train|bus|cab|taxi)\b/i;

export function takePrivate(input: string): PrivateParts {
  const values: Record<string, string> = {};
  const add = (name: string, v: string): void => {
    const value = v.trim().replace(/[,.]+$/, "");
    if (Object.values(values).includes(value)) return;
    let key = name;
    for (let n = 2; key in values; n++) key = `${name}${n}`;
    values[key] = value;
  };
  let text = input;
  const run = (r: Rule): void => {
    text = text.replace(r.re, (all: string, ...rest: unknown[]) => {
      const v = (rest.at(-1) as { v: string }).v;
      if (r.ok && !r.ok(v)) return all;
      for (const one of r.list ? v.split(/\s*(?:,|&|\band\b)\s*/) : [v]) if (one) add(r.name, one.replace(/^(?:Mr|Mrs|Ms|Miss)\.?\s+/, ""));
      return " \ue000 ";
    });
  };
  RULES.forEach(run);
  // "flight to New Delhi" and "flight to Navi Mumbai" name places, so only "for" counts there.
  if (FOR_PEOPLE.test(text) && !NOT_FOR_PEOPLE.test(text)) {
    const travel = TRAVEL.test(text);
    text = text.replace(FOR_FULL, (all: string, ...rest: unknown[]) => {
      if (travel && !/^for/i.test(all)) return all;
      for (const one of (rest.at(-1) as { v: string }).v.split(/\s*(?:,|&|\band\b)\s*/)) if (one) add("fullName", one);
      return " \ue000 ";
    });
  }
  // Close the gaps, with their commas and leftover joining words.
  text = text.replace(/(?:\s*(?:,|\b(?:and|with|for|my)\b)?\s*\ue000)+\s*(?=,|$|[.;?!])/giu, "").replace(/(?:[\s,]*\ue000)+[\s,]*(?=(?:in|on|at|from|to|about|with|and|for)\b)/giu, " ").replace(/\s*\ue000[\s\ue000]*/gu, " ").replace(/\s+([,.;?!])/g, "$1").replace(/^[\s,.;]+/, "").replace(/ {2,}/g, " ").trim();
  return { text, values };
}

/**
 * The user's words as the model may see them. A saved value becomes its name,
 * such as [profile.city], and any other private format is removed.
 */
export function maskForModel(text: string, values: Readonly<Record<string, string>>): string {
  let out = text.normalize("NFKC");
  for (const [ref, value] of Object.entries(values).sort((a, b) => b[1].length - a[1].length)) {
    const v = value.normalize("NFKC").trim();
    if (v.replace(/[^\p{L}\p{N}]/gu, "").length < 3) continue;
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+")}(?![\\p{L}\\p{N}])`, "giu");
    out = out.replace(re, () => `[${ref}]`);
  }
  return redact(out, []);
}
