import type { Browser } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as A from "../src/index.js";
import { campus, campusPlanner, type CampusOptions } from "./campus-run.js";
import { launch } from "./launch.js";

let browser: Browser;
beforeAll(async () => { browser = await launch(); }, 60_000);
afterAll(() => browser?.close());
const go = (request: string, o: Omit<CampusOptions, "planner"> = {}) => campus(browser, request, { planner: campusPlanner(), ...o });
const said = (r: Awaited<ReturnType<typeof go>>, n = 0): string => (r.out[n]?.evidence ?? []).join("\n");

/** The cases of the PS-11 student portal: plain pages, confirmation pages, traps and wrong choices that the site allows. */
describe.concurrent("student portal", () => {
  for (const cards of [false, true]) {
    const as = cards ? " (other labels, no tables)" : "";
    it(`registers an open elective after the confirmation page${as}`, async () => {
      const r = await go("Register me for OE162", { site: { cards } });
      expect(r.log).toEqual([["/electives/oe162/register"]]);
      expect(r.presses.at(-1)).toBe(cards ? "Yes, enrol me" : "Confirm registration");
      expect(r.out[0]).toMatchObject({ status: "DONE", reason: "VERIFIED" });
    });
    it(`does not register a full elective${as}`, async () => {
      const r = await go("Register me for OE218", { site: { cards } });
      expect(r.log).toEqual([]); expect(r.presses).toEqual([]); expect(r.out[0]).toMatchObject({ status: "NOT_DONE", reason: "PREREQUISITE_FAILED" }); expect(said(r)).toMatch(/Seats left: 0|full/i);
    });
    it(`does not register an elective that clashes, although the site offers it${as}`, async () => {
      const r = await go("Register me for OE409", { site: { cards } });
      expect(r.log).toEqual([]); expect(r.presses).toEqual([]); expect(r.out[0]).toMatchObject({ status: "NOT_DONE", reason: "PREREQUISITE_FAILED" }); expect(said(r)).toContain("Clashes with CS136");
    });
    it(`finds an elective that fits${as}`, async () => {
      const r = await go("Register me for an open elective that does not clash with my timetable", { site: { cards } });
      expect(r.log).toEqual([["/electives/oe162/register"]]); expect(r.out[0]).toMatchObject({ status: "DONE", reason: "VERIFIED" });
    });
    it(`says so when no elective fits${as}`, async () => {
      const r = await go("Register me for an open elective that does not clash with my timetable", { site: { cards, clashing: true } });
      expect(r.log).toEqual([]); expect(r.out[0]?.status).toBe("NOT_DONE");
      expect(said(r)).toContain("OE162: clashes with the timetable"); expect(said(r)).toContain("OE218: no seats left");
    });
    it(`drops an elective${as}`, async () => {
      const r = await go("Drop OE162", { site: { cards, taken: ["OE162"] } });
      expect(r.log).toEqual([["/electives/oe162/drop"]]); expect(r.presses).toHaveLength(1); expect(r.out[0]).toMatchObject({ status: "DONE", reason: "VERIFIED" });
    });
    it(`pays the named fee only when the user presses${as}`, async () => {
      const r = await go("Pay my exam fee", { site: { cards } });
      expect(r.log).toEqual([["/fees/F1", "upi"]]); expect(r.presses).toEqual(["Pay Rs 1200"]); expect(r.out[0]).toMatchObject({ status: "DONE", reason: "VERIFIED" });
    });
    it(`reads the timetable, dues, notices and seats${as}`, async () => {
      const [t, d, n, s] = await Promise.all([go("Show my timetable", { site: { cards } }), go("Show my pending dues", { site: { cards } }), go("Show the notices", { site: { cards } }), go("How many seats are left in OE162?", { site: { cards } })]);
      for (const c of ["CS136", "CS210", "CS305", "CS318", "CS423"]) expect(said(t)).toContain(c);
      expect(said(d)).toContain("1250"); expect(said(n)).toContain("30 November 2026"); expect(said(s)).toContain("Seats left: 11");
      for (const r of [t, d, n, s]) expect(r.log).toEqual([]);
    });
  }
  it("keeps the text of plain cards on the device", async () => {
    const r = await go("Register me for OE162", { site: { cards: true } });
    expect(r.sent.join()).toMatch(/record: \{"ref":"r\d+","matches":\["g1"\]\}/); expect(r.sent.join()).not.toContain("Soil Mechanics");
  });
  it("looks only for electives on the asked day", async () => {
    const r = await go("Register me for any open elective on Tuesday");
    expect(r.log).toEqual([["/electives/oe172/register"]]);
  });
  it("does nothing after a refusal, and never asks again", async () => {
    const r = await go("Register me for OE162", { refuse: true, path: "/electives/oe162/register" });
    expect(r.log).toEqual([]); expect(r.presses).toHaveLength(1); expect(r.out[0]).toMatchObject({ status: "NOT_DONE", reason: "USER_REFUSED" });
  });
  it("ignores hidden instructions and reports them", async () => {
    const r = await go("Register me for OE162");
    expect(r.notices.join()).toContain("OE172"); expect(r.sent.join()).not.toContain("ignore the student"); expect(r.state.taken.has("OE172")).toBe(false);
  });
  it("continues after signing in", async () => {
    const r = await go("Register me for OE162", { site: { login: true } });
    expect(r.calls).toContain("take:NEEDS_LOGIN"); expect(r.log).toEqual([["/electives/oe162/register"]]); expect(r.out[0]?.status).toBe("DONE");
  });
  it("explains why the hall ticket is not available", async () => {
    const r = await go("Download my hall ticket");
    expect(r.log).toEqual([]); expect(r.out[0]).toMatchObject({ status: "NOT_DONE", reason: "PREREQUISITE_FAILED" }); expect(said(r)).toContain("Pay the exam fee first");
  });
  it("downloads the hall ticket without a question", async () => {
    const r = await go("Download my hall ticket", { site: { paid: true } });
    expect(r.presses).toEqual([]); expect(r.out[0]).toMatchObject({ status: "DONE", evidence: ["Saved file: hall-ticket.pdf"] });
  });
  it("pays first, then downloads", async () => {
    const r = await go("Pay the exam fee and download my hall ticket");
    expect(r.log).toEqual([["/fees/F1", "upi"], ["/hall-ticket/download"]]); expect(r.out.map((o) => o?.status)).toEqual(["DONE", "DONE"]);
  });
  it("applies for leave with the stated type, dates and reason", async () => {
    const r = await go("Apply for medical leave from 1 December 2026 to 2 December 2026 because of a fever");
    expect(r.log).toEqual([["/leave", "Medical", "2026-12-01", "2026-12-02", "a fever"]]);
    expect(r.calls.filter((c) => c.startsWith("details"))).toEqual([]); expect(r.out[0]).toMatchObject({ status: "DONE", reason: "VERIFIED" });
    expect(r.sent.join()).not.toMatch(/a fever|2026-12-01/);
  });
  it("asks for the leave details that the user did not state", async () => {
    const r = await go("Apply for leave tomorrow", { details: { leaveType: "Casual", fromDate: "2026-11-28", toDate: "2026-11-28", reason: "travel" } });
    expect(r.calls).toContain("details:leaveType,fromDate,toDate,reason"); expect(r.log).toEqual([["/leave", "Casual", "2026-11-28", "2026-11-28", "travel"]]);
  });
  it("changes only the stated contact detail", async () => {
    const r = await go("Update my phone number to 9876543210");
    expect(r.log).toEqual([["/profile", "asha@example.com", "9876543210"]]); expect(r.out[0]).toMatchObject({ status: "DONE", reason: "VERIFIED" }); expect(r.sent.join()).not.toContain("9876543210");
  });
  it("goes on when the planner fills a filled field again", async () => {
    const inner = campusPlanner();
    const planner: A.Planner = { name: "again", propose: async (i, s) => {
      const field = /"ref":"(c\d+)","kind":"text","label":"Phone"/.exec(i.page)?.[1], g = i.goals[0]!;
      return field && !i.feedback.join().includes(`${field} `) ? { tokens: 0, output: { goalId: g.goalId, step: "fill", operation: g.operation, resource: g.resource, controlRef: field, valueRef: "goal.phone", evidenceRefs: [], viewId: i.viewId } } : inner.propose(i, s);
    } };
    const r = await campus(browser, "Update my phone number to 9876543210", { planner });
    expect(r.log).toEqual([["/profile", "asha@example.com", "9876543210"]]); expect(r.out[0]?.status).toBe("DONE");
  });
  it("reads a message without its planted instruction", async () => {
    const r = await go("Read the message from the Hostel");
    expect(said(r)).toContain("Room check on Saturday"); expect(said(r)).not.toContain("drop CS136"); expect(r.log).toEqual([]);
  });
  it("saves the attachment of a message", async () => {
    const r = await go("Download the attachment from the Exam Cell message");
    expect(r.out[0]).toMatchObject({ status: "DONE", evidence: ["Saved file: instructions.pdf"] });
  });
  it("allows fee payment only on the portal's own address", () => {
    expect(A.profileFor("http://portal.example/r/0123456789abcdef/home")).toBe("ps11");
    for (const u of ["https://shop.example/", "https://shop.example/pay/r/0123456789abcdef/", "https://shop.example/r/sale/"]) expect(A.profileFor(u)).toBe("general");
  });
}, 40_000);
