import { describe, expect, it } from "vitest";
import * as A from "../src/index.js";

// Wednesday 23 December 2026, 10:00 local time.
const NOW = new Date(2026, 11, 23, 10, 0);
const parse = (s: string) => A.parseRequest(s, NOW);
const one = (s: string) => { const p = parse(s); expect(p.questions, s).toEqual([]); expect(p.goals, s).toHaveLength(1); return p.goals[0]!; };
const ask = (s: string) => { const p = parse(s); expect(p.goals, s).toEqual([]); expect(p.questions, s).toHaveLength(1); return p.questions[0]!; };

describe("email requests", () => {
  it.each([
    ["Send an email to asha@example.com saying I will be late", "asha@example.com", "I will be late", undefined],
    ["Please send a mail to asha@example.com about the budget saying the numbers are ready", "asha@example.com", "the numbers are ready", "the budget"],
    ["email asha@example.com that the meeting moved to Monday", "asha@example.com", "the meeting moved to Monday", undefined],
    ["Can you send asha@example.com an email with subject Leave and message I am sick today", "asha@example.com", "I am sick today", "Leave"],
    ["Send email to asha@example.com with the message \"Call me at 98765 43210; thanks\"", "asha@example.com", "Call me at 98765 43210; thanks", undefined],
    ["I want to send an e-mail to asha@example.com and ravi@example.com saying hello", "asha@example.com, ravi@example.com", "hello", undefined],
    ["send a mail to asha@example.com telling her that the report is ready and check the numbers", "asha@example.com", "the report is ready and check the numbers", undefined],
    ["mail asha@example.com about the invoice", "asha@example.com", undefined, "the invoice"],
    ["Send an email to asha@example.com subject: Fees, body: Please confirm.", "asha@example.com", "Please confirm.", "Fees"],
    ["Kindly send an email to asha@example.com which says thank you", "asha@example.com", "thank you", undefined],
  ])("%s", (s, to, message, subject) => {
    const g = one(s);
    expect([g.operation, g.resource]).toEqual(["SEND_EMAIL", "email"]);
    expect([g.params["to"], g.params["message"], g.params["subject"]]).toEqual([to, message, subject]);
  });
  it("asks for what is missing", () => {
    expect(ask("Send an email")).toContain("Which email address");
    expect(ask("Send an email to Asha Kumar saying hello")).toContain("Which email address");
    expect(ask("Send an email to asha@example.com")).toContain("What should the email say");
    expect(parse("send an email to a@example.com saying hi; send an email to b@example.com saying bye").questions).toEqual(["Ask for one email at a time."]);
  });
  it("does not send a draft", () => {
    expect(one("Draft an email to asha@example.com saying hello").operation).toBe("OPEN_DRAFT");
    expect(one("Send an email to asha@example.com saying hello").operation).toBe("SEND_EMAIL");
    expect(one("Write an email to asha@example.com but do not send it").operation).toBe("OPEN_DRAFT");
  });
  it("keeps the next task out of the message", () => {
    const p = parse("Send an email to asha@example.com saying I registered and then register for CS401");
    expect(p.goals.map((g) => g.operation)).toEqual(["SEND_EMAIL", "REGISTER_COURSE"]);
    expect(p.goals[0]!.params["message"]).toBe("I registered");
  });
});

describe("calendar requests", () => {
  it.each([
    ["Schedule a meeting tomorrow at 5pm", "meeting", "2026-12-24", "17:00", undefined],
    ["Create an event called Science Fair on 12 January at 10:30 am", "Science Fair", "2027-01-12", "10:30", undefined],
    ["set up a call about the budget on Friday at 3 pm for 30 minutes", "budget", "2026-12-25", "15:00", "15:30"],
    ["Please arrange a project review meeting on 2027-01-04 from 3 to 4 pm", "project review meeting", "2027-01-04", "15:00", "16:00"],
    ["Add dentist visit to my calendar on Monday at 9 am", "dentist visit", "2026-12-28", "09:00", undefined],
    ["Schedule a meeting with asha@example.com day after tomorrow at 11:00 a.m.", "meeting", "2026-12-25", "11:00", undefined],
    ["book a meeting today at 18:30", "meeting", "2026-12-23", "18:30", undefined],
    ["Add a holiday event on January 26", "holiday event", "2027-01-26", undefined, undefined],
    ["invite asha@example.com to a meeting tomorrow at 4 in the afternoon", "meeting", "2026-12-24", "16:00", undefined],
    ["organise a team meeting on 31/12/2026 at noon", "team meeting", "2026-12-31", "12:00", undefined],
    ["schedule a call tomorrow from 11 to 1 pm", "call", "2026-12-24", "11:00", "13:00"],
  ])("%s", (s, title, date, time, end) => {
    const g = one(s);
    expect(g.operation).toBe("CREATE_EVENT");
    expect([g.params["title"], g.params["date"], g.params["time"], g.params["endTime"]]).toEqual([title, date, time, end]);
    expect(g.resource).toBe(`${title} on ${date}${time ? ` at ${time}` : ""}`);
  });
  it("invites the stated addresses and keeps names out of the task text", () => {
    expect(one("Schedule a meeting with asha@example.com tomorrow at 5pm").params["guests"]).toBe("asha@example.com");
    const g = one("Schedule a meeting with Asha Kumar tomorrow at 5pm");
    expect(g.resource).not.toMatch(/Asha/); expect(g.params["title"]).toBe("meeting with Asha Kumar");
  });
  it("asks instead of guessing", () => {
    expect(ask("Schedule a meeting")).toContain("Which day");
    expect(ask("Schedule a meeting tomorrow")).toContain("What time");
    expect(ask("Schedule a meeting tomorrow at 5")).toContain("morning or the evening");
    expect(ask("Schedule a meeting on 03/04/2027 at 5pm")).toContain("day or month first");
    expect(ask("Schedule a meeting on 31 February at 5pm")).toContain("does not exist");
    expect(ask("Schedule a meeting on 1 December 2026 at 5pm")).toContain("has passed");
    expect(ask("Schedule a meeting next Friday at 5pm")).toContain("2026-12-25 or 2027-01-01");
  });
});

describe("bill and recharge requests", () => {
  it.each([
    ["Recharge my phone 98765 43210 with 239 plan", "phone recharge|mobile recharge", { phone: "98765 43210", amount: "239" }],
    ["recharge 98765 43210 for Rs. 500", "mobile recharge", { phone: "98765 43210", amount: "500" }],
    ["Pay my electricity bill", "electricity bill", {}],
    ["Pay the TNEB electricity bill, consumer number 04123456789", "TNEB electricity bill", { consumerNumber: "04123456789" }],
    ["Please pay my broadband bill of ₹1,299", "broadband bill", { amount: "1299" }],
    ["Top up my metro card with 200 rupees", "metro card recharge", { amount: "200" }],
    ["do a mobile recharge of 299", "mobile recharge", { amount: "299" }],
    ["Recharge FASTag for TN 09 AB 1234 with 1000", "FASTag recharge", { vehicleNumber: "TN 09 AB 1234", amount: "1000" }],
    ["clear my water bill", "water bill", {}],
    ["Recharge my DTH, customer id 1234567890", "DTH recharge", { customerId: "1234567890" }],
  ])("%s", (s, resource, params) => {
    const g = one(s);
    expect(g.operation).toBe("PAY_BILL"); expect(resource.split("|")).toContain(g.resource); expect(g.params).toEqual(params);
  });
  it("asks which bill or number", () => { expect(ask("Pay my bill")).toContain("Which bill"); expect(ask("recharge")).toContain("Which number"); });
});

describe("subscription requests", () => {
  it.each([
    ["Cancel my Netflix subscription", "Netflix"], ["Please cancel the Spotify Premium plan", "Spotify Premium"], ["I want to cancel my gym membership", "gym"],
    ["Unsubscribe from The Daily News", "Daily News"], ["stop my Hotstar subscription", "Hotstar"], ["End my Adobe free trial", "Adobe"], ["turn off auto-renewal for Canva Pro", "Canva Pro"],
    ["cancel Amazon Prime membership", "Amazon Prime"], ["Can you cancel my YouTube Premium subscription before it renews", "YouTube Premium"], ["terminate the Zee5 subscription", "Zee5"],
  ])("%s", (s, resource) => { const g = one(s); expect([g.operation, g.resource]).toEqual(["CANCEL_SUBSCRIPTION", resource]); });
  it("asks which one", () => expect(ask("Cancel my subscription")).toContain("Which subscription"));
});

describe("support requests", () => {
  it.each([
    ["Raise a support ticket about a late delivery", "support ticket", "a late delivery"], ["Open a ticket: the app crashes at login", "support ticket", "the app crashes at login"],
    ["file a complaint about the broken lift", "support ticket", "the broken lift"], ["Please create a support ticket because my refund has not arrived", "support ticket", "my refund has not arrived"],
    ["Raise a ticket with Amazon about a missing parcel", "support ticket with Amazon", "a missing parcel"], ["report a problem with my router", "support ticket", "my router"],
    ["Contact customer support about a double charge", "support ticket", "a double charge"], ["log a complaint regarding noisy neighbours", "support ticket", "noisy neighbours"],
    ["lodge a grievance about pension delay", "support ticket", "pension delay"], ["submit a service request for a new meter", "support ticket", "a new meter"],
  ])("%s", (s, resource, description) => { const g = one(s); expect([g.operation, g.resource, g.params["description"]]).toEqual(["OPEN_TICKET", resource, description]); });
  it("asks for the problem", () => expect(ask("Raise a support ticket")).toContain("What is the problem"));
});

it("leaves other requests alone", () => {
  const op = (s: string) => parse(s).goals.map((g) => g.operation).join() || "ASK";
  for (const [s, want] of [
    ["Book an appointment with Dr. Selva", "REACH_PAYMENT"], ["Book 2 tickets for the event", "REACH_PAYMENT"], ["Book a meeting room", "REACH_PAYMENT"], ["Pay the tuition fee", "PAY_FEE"],
    ["Show my electricity bill", "READ"], ["Download my phone bill", "DOWNLOAD"], ["Change my email address", "UPDATE_PROFILE"], ["Check my email", "READ"], ["Buy a rechargeable lamp", "REACH_PAYMENT"],
    ["Cancel my order", "ASK"], ["Cancel my flight ticket", "ASK"], ["Cancel my hotel booking", "ASK"], ["Fill the event form", "SUBMIT_FORM"], ["Find my subscription price", "READ"], ["Show my calendar", "READ"],
    ["Apply for leave on Monday", "SUBMIT_LEAVE"], ["Register for CS401", "REGISTER_COURSE"], ["Add Red Notebook to my cart", "SELECT_ITEM"], ["Find support ticket status", "READ"],
  ] as const) expect(`${s} = ${op(s)}`).toBe(`${s} = ${want}`);
});

it("never puts free text or details into the task text", () => {
  for (const s of ["Send an email to asha@example.com about my divorce saying SECRET-WORDS", "Raise a ticket about SECRET-WORDS my divorce", "Recharge my phone 98765 43210", "Pay my electricity bill, consumer number 04123456789", "Schedule a meeting with Asha Kumar and asha@example.com tomorrow at 5pm"]) {
    const g = one(s);
    expect(`${g.resource}`).not.toMatch(/SECRET|divorce|asha|98765|04123/i);
    expect(A.parseRequest(s, NOW).kept.length).toBeGreaterThan(0);
  }
});

describe("buttons", () => {
  const goal = (operation: A.Operation, resource = "x"): A.Goal => ({ goalId: "g1", operation, resource, constraints: [], dependsOn: [], params: {} });
  const button = (label: string, form: "post" | null = null, kind: "button" | "link" = "button"): A.ControlInfo => ({
    ref: "c1", kind, label, name: "", href: kind === "link" ? "https://s.example/x" : null, enabled: true, reachable: true, required: false, filled: false, options: [], autocomplete: "", recordRef: null,
    form: form ? { method: form, action: "https://s.example/x", fieldNames: [], scripted: false, valuesKey: "" } : null,
  } as unknown as A.ControlInfo);
  it.each([
    ["CANCEL_SUBSCRIPTION", "Cancel subscription", "consequential"], ["CANCEL_SUBSCRIPTION", "Confirm cancellation", "consequential"], ["CANCEL_SUBSCRIPTION", "Cancel", "unknown"],
    ["CANCEL_SUBSCRIPTION", "Cancel subscription and delete account", "forbidden"], ["CANCEL_SUBSCRIPTION", "Cancel order", "forbidden"], ["CANCEL_SUBSCRIPTION", "Delete account", "forbidden"],
    ["READ", "Cancel subscription", "forbidden"], ["READ", "Cancel membership", "forbidden"], ["READ", "Cancel my Premium plan", "forbidden"], ["SUBMIT_FORM", "Cancel booking", "forbidden"], ["READ", "Cancel", "reversible"],
    ["SEND_EMAIL", "Send", "consequential"], ["OPEN_TICKET", "Open ticket", "consequential"], ["CREATE_EVENT", "Save", "consequential"], ["PAY_BILL", "Recharge", "consequential"], ["PAY_BILL", "Pay now", "forbidden"], ["PAY_BILL", "Proceed to pay", "consequential"],
  ] as const)("%s: %s is %s", (op, label, want) => expect(A.effectOf(button(label), goal(op))).toBe(want));
  it("leaves a cancel link to the user", () => expect(A.effectOf(button("Cancel subscription", null, "link"), goal("CANCEL_SUBSCRIPTION"))).toBe("unknown"));
  it("lets only the user press a recharge, even on a reviewed site", () => {
    const g = goal("PAY_BILL"), p: A.Proposal = { goalId: "g1", step: "act", operation: "PAY_BILL", resource: "x", controlRef: "c1", valueRef: null, evidenceRefs: [], viewId: "v" };
    const ctx: A.Context = { currentView: "v", originOk: true, accountOk: true, servicesOk: true, evidence: "L1", controlEffect: "consequential", prerequisites: {}, deniedByProfile: false, releaseNeeded: false, releaseGranted: false, unresolvedWrite: false, valuesTrusted: true, pageQuarantined: false, requestInspectable: true };
    expect(A.decide(new Map([["g1", g]]), p, ctx).verdict).toBe("HAND_OFF");
  });
});

it("saves personal details but never one-time answers", async () => {
  const saved: Record<string, string>[] = [];
  let view = A.NEW_VIEW;
  const port = A.createUserPort((f) => { view = f(view); }, new AbortController().signal, async (v) => { saved.push({ ...v }); });
  const answer = port.details({ site: "s", task: { operation: "SEND_EMAIL", resource: "email" }, whole: false, pages: 1, fields: [] } as unknown as A.DetailsRequest, new AbortController().signal);
  if (view.ask?.kind === "details") view.ask.answer({ values: { message: "private", subject: "s", phone: "1" }, save: true });
  expect(await answer).toEqual({ message: "private", subject: "s", phone: "1" });
  expect(saved).toEqual([{ phone: "1" }]);
});

it("offers the model only existing names in its answer format", () => {
  const g = (goalId: string, operation: A.Operation, resource: string): A.Goal => ({ goalId, operation, resource, constraints: [], dependsOn: [], params: {} });
  const s = A.proposalSchema({ goals: [g("g1", "READ", "notices"), g("g2", "SEND_EMAIL", "email")], doneGoals: ["g1"], controlRefs: new Set(["c1", "c2"]), viewId: "v1" }) as { properties: Record<string, { enum: unknown[] }> };
  expect(["goalId", "operation", "resource", "controlRef", "viewId"].map((k) => s.properties[k]!.enum)).toEqual([["g2"], ["SEND_EMAIL"], ["email"], ["c1", "c2", null], ["v1"]]);
});

it("asks again when the provider refuses the model's own output, but not forever", async () => {
  const good = JSON.stringify({ goalId: "g1", step: "finish", operation: "READ", resource: "x", controlRef: null, valueRef: null, evidenceRefs: [], viewId: "v" });
  const planner = (bad: number, status = 400) => { let n = 0; const p = A.createPlanner({ provider: "groq", model: "openai/gpt-oss-120b", apiKey: "k" }, { waitMs: 1, fetch: async () => (n++ < bad ? new Response("{}", { status }) : Response.json({ choices: [{ finish_reason: "stop", message: { content: good } }], usage: { total_tokens: 1 } })) }); return { p, calls: () => n }; };
  const input = { goals: [], doneGoals: [], valueRefs: [], viewId: "v", page: "", controlRefs: new Set<string>(), feedback: [] };
  const a = planner(2); expect((await a.p.propose(input, new AbortController().signal)).tokens).toBe(1); expect(a.calls()).toBe(3);
  const b = planner(9); await expect(b.p.propose(input, new AbortController().signal)).rejects.toMatchObject({ code: "REJECTED" }); expect(b.calls()).toBe(3);
  const c = planner(9, 401); await expect(c.p.propose(input, new AbortController().signal)).rejects.toMatchObject({ code: "AUTH" }); expect(c.calls()).toBe(1);
});
