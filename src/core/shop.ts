import { safe } from "./answer.js";
import type { ControlInfo, Snapshot } from "./types.js";

export type Order = "discount" | "popular" | "rating" | "price" | "";
export interface Wish { readonly terms: string; readonly max: number | null; readonly order: Order }

const LIMIT = /\b(?:under|below|less than|within|up ?to|at most|max(?:imum)?|not more than|budget(?: of)?)\s*(?:₹|\brs\.?|\binr\b)?\s*(\d[\d,]*(?:\.\d+)?)\s*(k|thousand|lakhs?|l)?\b(?!\s*(?:%|days?|hours?|minutes?|mins?|km|kg|years?))/i;
const RANK = /\b(best[- ]?sell(?:ing|ers?)|most (?:popular|sold)|popular|trending|(?:best|highest|biggest|top) (?:discounts?|offers?|deals?)|discount(?:s|ed)?|offers?|deals?|(?:best|highest|top)[- ]?rated|cheapest|lowest price|best|top)\b/gi;
/** Requests about the user's own records, study or travel are not product searches. */
const NOT_GOODS = /\b(my|elective|electives|course|courses|class|exam|timetable|fee|fees|leave|notice|notices|hotels?|rooms?|flights?|trains?|bus(?:es)?|cabs?|movies?|films?|tickets?|doctors?|restaurants?|appointments?|schools?|colleges?)\b/i;
const NOISE = /^\W*(?:(?:please|kindly|can you|could you|i want|i need|to|give|suggest|recommend|show|find|search|get|tell|list|look|compare|check|buy|order|purchase|book|which|what|is|are|the|a|an|me|us|some|any|good|for|on|of|in|with|and|by|at|from|all|one)\b\W*)+|(?:\W*\b(?:please|the|a|an|for|on|of|in|with|and|by|at|from|to|me|available|online|now|here|site|this|price|prices|is|are)\b)+\W*$/gi;

/** "best discounts on mobile under 25k". null if this is not a search for goods. */
export function readWish(text: string): Wish | null {
  const m = LIMIT.exec(text);
  const unit = m?.[2]?.toLowerCase() ?? "";
  const n = m ? Number((m[1] as string).replace(/,/g, "")) * (/^(k|t)/.test(unit) ? 1000 : /^l/.test(unit) ? 100_000 : 1) : null;
  const max = n !== null && n >= 50 ? n : null;
  const rank = (text.match(RANK) ?? []).map((r) => r.toLowerCase());
  if ((max === null && rank.length === 0) || NOT_GOODS.test(text)) return null;
  let terms = (max !== null && m ? text.replace(m[0], " ") : text).replace(RANK, " ").replace(/[?!.,]+(?=\s|$)/g, " ").replace(/\s+/g, " ").trim();
  for (let p = ""; p !== terms;) { p = terms; terms = terms.replace(NOISE, " ").trim(); }
  const has = (r: RegExp): boolean => rank.some((x) => r.test(x));
  const order: Order = has(/discount|offer|deal/) ? "discount" : has(/sell|popular|sold|trending/) ? "popular" : has(/rated/) ? "rating" : has(/cheap|lowest/) ? "price" : has(/best|top/) ? "rating" : "";
  return { terms: terms.slice(0, 80), max, order };
}

/** The site's own search box. */
export const searchBox = (snap: Snapshot): ControlInfo | null => snap.controls.find((c) => c.kind === "text" && c.enabled && c.reachable && !/e-?mail|newsletter|pin ?code|coupon/i.test(`${c.label} ${c.name}`) &&
  (c.format === "search" || /\bsearch\b/i.test(c.label) || /^(q|k|query|search\w*|keywords?|field-keywords)$/i.test(c.name))) ?? null;

export interface Offer { readonly name: string; readonly price: number; readonly off: number; readonly stars: number; readonly votes: number; readonly popular: number }
const MONEY = /(?:₹|\brs\.?|\binr)\s?(\d[\d,]*)(?:\.\d+)?/gi;
const NOT_PRICE_BEFORE = /(save|m\.?r\.?p\.?:?|emi( from)?|extra|up ?to|flat|cashback|coupon|exchange|was|list price:?)\W*$/i;
const NOT_PRICE_AFTER = /^\s*(\/|per\b|a month|off\b|cashback|coupon|x\b)/i;
/** Search results for a phone are full of covers and cables. */
const ACCESSORY = /\b(cover|covers|case|cases|charger|cable|adapter|tempered|protector|guard|holder|stand|strap|skin|sticker|pouch|earphones?|refurbished|renewed)\b/i;
const count = (s: string, unit = ""): number => Number(s.replace(/,/g, "")) * (/k/i.test(unit) ? 1000 : /l|lakh/i.test(unit) ? 100_000 : 1);

export function readOffers(snap: Snapshot, wish: Wish): Offer[] {
  const out = new Map<string, Offer>();
  for (const r of snap.records) {
    const amounts = [...r.text.matchAll(MONEY)].filter((m) => !NOT_PRICE_BEFORE.test(r.text.slice(Math.max(0, m.index - 16), m.index)) && !NOT_PRICE_AFTER.test(r.text.slice(m.index + m[0].length)));
    const links = snap.controls.filter((c) => c.kind === "link" && c.recordRef === r.ref).map((c) => c.label);
    const name = (r.heading || links.sort((a, b) => b.length - a.length)[0] || "").replace(/(?:₹|\brs\.?)\s?\d.*$/i, "").replace(/\s+[1-5](?:\.\d)?\s+\d[\d,]*\s*(?:ratings|reviews).*$/i, "").replace(/^\d{1,3}\.\s+/, "").replace(/[\s|]+$/, "").trim();
    const price = amounts[0] ? count(amounts[0][1] as string) : 0;
    if (name.length < 4 || price <= 0 || (wish.max !== null && price > wish.max) || /\b(sponsored|out of stock|currently unavailable)\b/i.test(r.text)) continue;
    if (ACCESSORY.test(name) && !ACCESSORY.test(wish.terms)) continue;
    const stars = /\b([1-5](?:\.\d)?)\s*(?:out of 5|★|stars?)/i.exec(r.text)?.[1] ?? /\b([1-5](?:\.\d)?)\s+\d[\d,]*\s*(?:ratings|reviews)/i.exec(r.text)?.[1] ?? /(?:★|rating:?)\s*([1-5](?:\.\d)?)\b/i.exec(r.text)?.[1];
    const votes = /\b(\d[\d,.]*)\s*(k|l|lakh)?\+?\s*(?:ratings|reviews)/i.exec(r.text);
    const bought = /\b(\d[\d,.]*)\s*(k|l|lakh)?\+?\s*(?:bought|sold)/i.exec(r.text);
    const key = name.toLowerCase().slice(0, 60);
    if (!out.has(key)) out.set(key, {
      name: name.slice(0, 110), price, off: Number(/\b(\d{1,2})\s?%\s*(?:off|discount)/i.exec(r.text)?.[1] ?? /\(-?(\d{1,2})%\)|-(\d{1,2})%/.exec(r.text)?.slice(1).find(Boolean) ?? 0), stars: Number(stars ?? 0), votes: votes ? count(votes[1] as string, votes[2]) : 0,
      popular: (/\bbest ?seller\b|#1\b/i.test(r.text) ? 1e9 : 0) + (bought ? count(bought[1] as string, bought[2]) : 0),
    });
  }
  return [...out.values()];
}

const rupees = (n: number): string => `₹${n.toLocaleString("en-IN")}`;
/** The best matches on this page, with the facts that decided the order. */
export function answerOffers(offers: readonly Offer[], wish: Wish): string[] {
  const by: Record<Exclude<Order, "">, (o: Offer) => number> = { discount: (o) => o.off, popular: (o) => o.popular || o.votes / 1e6, rating: (o) => (o.votes >= 20 || offers.every((x) => x.votes === 0) ? o.stars : o.stars / 10), price: (o) => 1e9 - o.price };
  const score = wish.order === "" ? () => 0 : by[wish.order];
  const known = wish.order === "" || wish.order === "price" || offers.some((o) => score(o) > 0);
  const named = { discount: "highest discount first", popular: "best selling first", rating: "highest rating first", price: "lowest price first", "": "in the site's order" }[known ? wish.order : ""];
  const missing = known ? "" : ` The page does not show ${{ discount: "discounts", popular: "sales", rating: "ratings", price: "", "": "" }[wish.order]}.`;
  const lines = [...offers].sort((a, b) => score(b) - score(a)).slice(0, 5).map((o) => [o.name, rupees(o.price), o.off ? `${o.off}% off` : "", o.stars ? `${o.stars} stars` : "", o.popular >= 1e9 ? "Best seller" : ""].filter(Boolean).join(" · "));
  const good = safe(lines, 5);
  return good.length > 0 ? [`From the first page of results, ${named}.${missing}`, ...good] : [];
}
