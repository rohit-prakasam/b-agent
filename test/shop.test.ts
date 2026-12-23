import http from "node:http";
import type { AddressInfo } from "node:net";
import { build } from "esbuild";
import type { Browser } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as A from "../src/index.js";
import type { PageReader } from "../src/page-reader/index.js";
import { launch } from "./launch.js";

declare global { var __r: PageReader }
const ITEMS = [
  "Alpha One 5G (Black, 128 GB)|₹24,999 ₹29,999 16% off|4.4 ★ 12,000 ratings", "Beta Max 5G (Blue)|₹14,999 M.R.P: ₹24,999 40% off EMI from ₹727/month|4.1 ★ 3,000 ratings Best seller",
  "Gamma Pro|₹45,999 ₹60,000 23% off|4.8 ★ 900 ratings", "Clear back cover for Alpha One|₹99 ₹999 90% off|4.0 ★ 50 ratings", "Delta Lite|₹9,999 ₹12,000 17% off|3.9 ★ 800 ratings Sponsored",
  "Omega 5|Save ₹2,000 ₹18,500 ₹20,500 10% off|4.6 ★ 5,000 ratings",
];
const card = (i: string): string => { const [n, p, r] = i.split("|"); return `<div class="x1"><a href="/p/${encodeURIComponent(n!)}">${n}</a><div>${r}</div><div>${p}</div></div>`; };
let browser: Browser, server: http.Server, origin = "", script = "", log: string[] = [];
beforeAll(async () => {
  script = (await build({ stdin: { contents: 'import {createPageReader} from "./src/page-reader/index.ts"; globalThis.__r ??= createPageReader();', resolveDir: process.cwd() }, bundle: true, write: false, format: "iife", target: "es2022" })).outputFiles[0]!.text;
  server = http.createServer((q, s) => {
    const u = new URL(q.url!, "http://x"); if (u.pathname !== "/favicon.ico") log.push(u.pathname + u.search);
    s.setHeader("content-type", "text/html; charset=utf-8");
    const form = u.pathname === "/js" ? `<input placeholder="Search for products" id="b"><script>b.onkeydown=e=>{if(e.key==="Enter")location="/s?q="+encodeURIComponent(b.value)}</script>` : `<form action="/s"><input name="q" placeholder="Search"></form>`;
    s.end(`<!doctype html><title>Shop</title>${form}<main>${u.pathname === "/s" ? `<h1>Results</h1><div>${(u.searchParams.get("q") === "nothing" ? [] : ITEMS).map(card).join("")}</div>` : "<h1>Welcome</h1><p>Deals every day</p>"}</main>`);
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await launch();
}, 60_000);
afterAll(async () => { await browser?.close(); server?.closeAllConnections(); server?.close(); });

async function go(request: string, path = "/") {
  log = [];
  const ctx = await browser.newContext({ viewport: { width: 412, height: 800 } }), page = await ctx.newPage();
  await page.goto(origin + path);
  const ready = async (): Promise<void> => { await page.waitForLoadState("domcontentloaded"); await page.evaluate(script); };
  const driver: A.Driver = {
    requestInspectable: false, observe: async () => { await ready(); return page.evaluate(() => globalThis.__r.snapshot()); },
    perform: async (v, r, a, x) => { await ready(); return page.evaluate(([v, r, a, x]) => globalThis.__r.perform(v!, r!, a as "click", x!), [v, r, a, x] as const); },
    armPress: async () => false, pressState: async () => "none", disarm: async () => undefined,
  };
  let asked = 0;
  const planner: A.Planner = { name: "none", propose: async () => { asked++; throw new A.ModelError("UNAVAILABLE"); } };
  const no = async () => false;
  const user: A.UserPort = { status: () => undefined, approve: no, press: async () => "cancel", release: no, details: async () => null, takeOver: no, notices: () => undefined };
  const p = A.parseRequest(request); expect(p.questions).toEqual([]);
  const journal = new A.Journal(new A.MemoryBackend());
  await journal.saveRun(A.newRun({ runId: "r", goals: p.goals, startUrl: page.url(), origins: [origin], profile: "general", privacyMode: "strict", planner: "none", now: 1 }));
  const run = await new A.Engine({ journal, driver, planner, user, profileValues: {}, profile: "general", privacyMode: "strict", exemptOrigins: [origin] }).run("r", new AbortController().signal);
  await ctx.close();
  return { out: run.outcomes["g1"], asked, log };
}

describe.concurrent("product requests", () => {
  it.each([
    ["best discounts on mobile under 25k", "mobile", 25000, "discount"], ["give me the best selling phone", "phone", null, "popular"], ["cheapest laptop below Rs 40,000", "laptop", 40000, "price"], ["show mobiles under 1.5 lakh", "mobiles", 150000, ""],
    ["suggest a good phone under ₹20000", "phone", 20000, ""], ["find top rated headphones", "headphones", null, "rating"],
  ])("understands %s", (text, terms, max, order) => { expect(A.readWish(text)).toEqual({ terms, max, order }); expect(A.parseRequest(text).goals[0]).toMatchObject({ operation: "READ", params: { search: terms } }); });
  it.each(["Which electives are open?", "Show my timetable", "Show the best hotels in Goa under 3000", "Register for CS401", "Show notices within 5 days", "Find my subscription price"])("leaves %s alone", (t) => expect(A.readWish(t)).toBeNull());
  it.each(["book the best selling phone under 25k", "buy a mobile under 25k", "search for phones under 25000 and book the best one"])("asks which product: %s", (t) => expect(A.parseRequest(t).questions).toHaveLength(1));
});
it("keeps a named product as a purchase", () => { expect(A.parseRequest("Buy a Sony WH-1000XM5 under 25000").goals[0]?.operation).toBe("REACH_PAYMENT"); });
describe("product search", () => {
  it("compares discounts under the limit, without covers and advertisements", async () => {
    const r = await go("best discounts on mobile under 25k");
    expect(r.log).toEqual(["/", "/s?q=mobile"]); expect(r.asked).toBe(0);
    expect(r.out).toMatchObject({ status: "DONE", evidence: ["From the first page of results, highest discount first.", "Beta Max 5G (Blue) · ₹14,999 · 40% off · 4.1 stars · Best seller", "Alpha One 5G (Black, 128 GB) · ₹24,999 · 16% off · 4.4 stars", "Omega 5 · ₹18,500 · 10% off · 4.6 stars"] });
  }, 30_000);
  it("uses a search box that works by script", async () => {
    const r = await go("give me the best selling phone", "/js");
    expect(r.log).toEqual(["/js", "/s?q=phone"]); expect(r.out?.evidence[1]).toContain("Beta Max");
  }, 30_000);
  it("says so when nothing is found", async () => { expect((await go("cheapest nothing")).out).toMatchObject({ status: "NOT_DONE", reason: "NOT_FOUND" }); }, 30_000);
});
