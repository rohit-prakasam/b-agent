import { describe, expect, it } from "vitest";
import * as A from "../src/index.js";

const goal = (operation: A.Operation, resource: string): A.Goal => ({ goalId: "g1", operation, resource, constraints: [], dependsOn: [], params: {} });
const form = (o: Partial<A.FormInfo> = {}): A.FormInfo => ({ method: "post", action: "https://x.example/register", fieldNames: ["course"], valuesKey: "", scripted: false, ...o });
const ctl = (o: Partial<A.ControlInfo> = {}): A.ControlInfo => ({ ref: "c1", kind: "submit", label: "Register", enabled: true, reachable: true, filled: false, required: false, name: "", autocomplete: "", options: [], href: null, recordRef: "r1", form: form(), ...o });
const rec = (text: string, ref = "r1", heading = ""): A.RecordInfo => ({ ref, heading, text, cells: {} });
const snap = (o: Partial<A.Snapshot> = {}): A.Snapshot => ({ viewId: "v", url: "https://x.example/courses", title: "", headings: [], controls: [ctl()], records: [rec("CS401 Machine Learning")], texts: [], hiddenTexts: [], signals: { login: false, otp: false, captcha: false, payment: false }, unsupported: [], ...o });
const O = ["https://x.example"];

describe("control effects", () => {
  const reg = goal("REGISTER_COURSE", "CS401");
  it.each<[string, A.Goal, Partial<A.ControlInfo>, A.ControlEffect]>([
    ["safe-looking label on a post form", reg, { label: "Next" }, "consequential"],
    ["pay button during registration", reg, { label: "Pay now" }, "forbidden"],
    ["place order while reaching payment", goal("REACH_PAYMENT", "Blue Notebook"), { label: "Place order" }, "forbidden"],
    ["delete", reg, { label: "Delete account", kind: "button", form: null }, "forbidden"],
    ["drop while registering", reg, { label: "Drop CS401" }, "forbidden"],
    ["unlabelled button", reg, { label: "", kind: "button", form: null }, "unknown"],
    ["GET form that commits", reg, { label: "Register", form: form({ method: "get" }) }, "consequential"],
    ["search", reg, { label: "Search", form: form({ method: "get" }) }, "reversible"],
    ["scripted link", reg, { kind: "link", label: "Register", href: "javascript:go()", form: null }, "unknown"],
    ["link that registers", reg, { kind: "link", label: "Register", href: "https://x.example/register?course=CS401", form: null }, "consequential"],
    ["link that may register on any path", reg, { kind: "link", label: "Register", href: "https://x.example/r/881", form: null }, "unknown"],
    ["plain link", reg, { kind: "link", label: "Courses", href: "https://x.example/courses", form: null }, "none"],
    ["logout link", reg, { kind: "link", label: "Log out", href: "https://x.example/bye", form: null }, "forbidden"],
    ["card field", reg, { kind: "text", label: "Card number" }, "forbidden"],
    ["one-time code field", reg, { kind: "text", label: "Code", autocomplete: "one-time-code" }, "forbidden"],
  ])("%s", (_n, g, c, want) => expect(A.effectOf(ctl(c), g)).toBe(want));
});

describe("evidence", () => {
  const g = goal("REGISTER_COURSE", "CS401");
  it("needs the item, the form target and the field", () => {
    expect(A.bindEvidence(g, ctl(), snap(), O).evidence).toBe("L2");
    expect(A.bindEvidence(g, ctl(), snap({ records: [rec("CS401L Lab")] }), O)).toMatchObject({ evidence: "L3", mismatch: true });
    expect(A.bindEvidence(g, ctl({ form: form({ action: "https://x.example.evil.com/register" }) }), snap(), O).mismatch).toBe(true);
    expect(A.bindEvidence(g, ctl({ form: form({ scripted: true }) }), snap(), O).evidence).toBe("L3");
    expect(A.bindEvidence(g, ctl({ form: form({ fieldNames: ["x"] }) }), snap(), O).evidence).toBe("L3");
    expect(A.bindEvidence(g, ctl({ recordRef: null }), snap({ headings: ["CS402 Compilers"], records: [] }), O).evidence).toBe("L3");
  });
});

describe("outcomes", () => {
  const g = goal("REGISTER_COURSE", "CS401");
  const v = (before: string[], after: string[], g2 = g) => A.verifyOutcome(g2, snap({ records: [], texts: before }), snap({ records: [], texts: after })).state;
  it("trusts only fresh text about this item", () => {
    expect(v([], ["CS401 registered"])).toBe("APPLIED");
    expect(v(["CS401 registered"], ["CS401 registered"])).toBe("UNCLEAR");
    expect(v([], ["CS301 registered"])).toBe("UNCLEAR");
    expect(v([], ["CS401 could not be registered"])).not.toBe("APPLIED");
    expect(v([], ["CS401 is not registered"])).not.toBe("APPLIED");
    expect(v([], ["CS401 will be registered after approval"])).not.toBe("APPLIED");
    expect(v([], ["You have not been registered for CS401"])).not.toBe("APPLIED");
    expect(v([], ["Register for CS401"])).toBe("UNCLEAR");
    expect(v([], ["No forms submitted yet"], goal("SUBMIT_FORM", "event form"))).not.toBe("APPLIED");
  });
});

describe("saved details go into matching fields only", () => {
  it.each<[string, string, boolean]>([["email", "Email address", true], ["email", "Full name", false], ["phone", "Email", false], ["fullName", "Email", false], ["fullName", "Name", true], ["phone", "Mobile number", true], ["pinCode", "PIN code", true]])("%s into %s: %s", (name, label, ok) =>
    expect(A.valueFits(name, ctl({ kind: "text", label }))).toBe(ok));
});

describe("redaction edges", () => {
  it.each(["+91-98765-43210", "9 8 7 6 5 4 3 2 1 0", "asha​@example.com", "ASHA@EXAMPLE.COM", "4111-1111-1111-1111", "Aadhaar: 1234 5678 9012", "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc"])("removes %s", (t) => {
    const out = A.redact(`x ${t} y`, ["98765 43210", "asha@example.com"]).replace(/[\s​-]/g, "").toLowerCase();
    for (const p of ["9876543210", "asha@", "411111", "123456789012", "eyj"]) expect(out).not.toContain(p);
  });
  it("keeps ordinary values", () => { for (const t of ["CS401 Machine Learning", "₹45,000", "10 January 2027", "Seats 5 of 60"]) expect(A.redact(t, [])).toBe(t); });
});

describe("outcomes in tables and forms", () => {
  const row = (cells: Record<string, string>): A.RecordInfo => ({ ref: "r1", heading: "", text: Object.values(cells).join(" "), cells });
  it("judges each cell on its own", () => {
    const g = goal("REGISTER_COURSE", "CS401");
    const after = (cells: Record<string, string>) => A.verifyOutcome(g, snap({ records: [] }), snap({ records: [row(cells)] })).state;
    expect(after({ Code: "CS401", Clash: "No clash", Status: "Registered" })).toBe("APPLIED");
    expect(after({ Code: "CS401", Status: "Not registered" })).not.toBe("APPLIED");
    expect(after({ Code: "CS401", Status: "Waitlisted" })).not.toBe("APPLIED");
    expect(A.verifyOutcome(goal("DROP_COURSE", "CS401"), snap({ records: [] }), snap({ records: [row({ Code: "CS401", Status: "Not registered" })] })).state).toBe("APPLIED");
  });
  it("judges each sentence of a form reply", () => {
    const f = (t: string) => A.verifyOutcome(goal("SUBMIT_FORM", "event form"), snap({ texts: [] }), snap({ texts: [t] })).state;
    expect(f("Thank you. We will contact you soon.")).toBe("APPLIED");
    expect(f("Your seat will be confirmed after payment.")).not.toBe("APPLIED");
    expect(f("Email is required.")).toBe("NOT_APPLIED");
  });
});
