import { describe, expect, it } from "vitest";
import * as A from "../src/index.js";

const LEAK = /asha|kumar|ravi|das\b|98765|43210|lake road|600001|okaxis|HDFC0|ABCDE|1234 ?5678|2004|1994/i;
const page: A.Snapshot = { viewId: "v1", url: "https://a.example/", title: "Shop", headings: [], controls: [], records: [], texts: [], hiddenTexts: [], signals: { login: false, otp: false, captcha: false, payment: false }, unsupported: [] };

/** The exact bytes that an adapter would send. */
async function sent(request: string, saved: Record<string, string> = {}): Promise<{ body: string; p: A.ParsedRequest }> {
  const p = A.parseRequest(request);
  const values = { ...Object.fromEntries(p.goals.flatMap((g) => Object.entries(g.params).map(([k, v]) => [`goal.${k}`, v]))), ...Object.fromEntries(Object.entries(saved).map(([k, v]) => [`profile.${k}`, v])) };
  const view = await A.buildSafeView(page, { mode: "strict", known: Object.values(values), goals: p.goals });
  let body = "";
  const planner = A.createPlanner({ provider: "groq", model: "openai/gpt-oss-120b", apiKey: "k", baseUrl: "https://api.groq.com/openai/v1" } as A.ModelConfig, { fetch: async (_u, i) => { body = String(i?.body); throw new Error("stop"); } });
  await planner.propose(A.plannerInput(view, { goals: p.goals, doneGoals: [], valueRefs: Object.keys(values), viewId: "v1", controlRefs: new Set(), feedback: [] }, values), new AbortController().signal).catch(() => undefined);
  return { body, p };
}

const PRIVATE = [
  "Book a hotel for Asha Kumar 98765 43210 asha@example.com in Mumbai",
  "Book a hotel in Mumbai for Asha Kumar",
  "Book a hotel in Mumbai for Asha Kumar and Ravi Das",
  "Book a hotel in Mumbai for Mr. Ravi Das and Mrs. Asha Kumar",
  "Book a flight from Chennai to Mumbai for Asha Kumar",
  "Book a flight from Chennai to Mumbai for passengers Asha Kumar and Ravi Das",
  "Book a train from Chennai to Mumbai, passenger Asha Kumar, age 22",
  "Book a bus from Chennai to Bangalore for Asha Kumar, 9876543210",
  "Book a bus to Bangalore for Asha (22)",
  "Book an appointment for Asha Kumar in Chennai",
  "Book a dermatologist appointment for patient Asha Kumar tomorrow",
  "Book a table for guest Asha Kumar",
  "My name is Asha Kumar and book a hotel in Mumbai",
  "my name is asha kumar, book a hotel in mumbai",
  "My name is Asha Kumar. Book a hotel in Mumbai",
  "I am Asha Kumar and book a hotel in Mumbai",
  "I'm Asha, book a hotel in Mumbai",
  "Book a hotel in Mumbai in the name of Asha Kumar",
  "Book a hotel in Mumbai, name: Asha Kumar, phone: 98765 43210",
  "Book a hotel in Mumbai with name Asha Kumar and phone 98765 43210",
  "Book a hotel in Mumbai with name = asha kumar; email = asha@example.com",
  "Fill the admission form with name: Asha Kumar, date of birth: 09/04/2004",
  "Fill the admission form, dob 9 April 2004",
  "Fill the admission form, born on 2004-04-09",
  "Fill the admission form for student Asha Kumar",
  "Submit the form on behalf of Asha Kumar",
  "Submit the contact form with my mobile number +91 98765 43210",
  "Submit the contact form and call me on 98765-43210",
  "Submit the contact form with (98765) 43210",
  "Submit the contact form with my email asha.kumar@example.co.in",
  "Submit the contact form, email id is asha@example.com",
  "Buy a USB cable and deliver it to 12 Lake Road, Chennai 600001",
  "Buy a USB cable, address: 12 Lake Road, Chennai, pin code 600001",
  "Buy a USB cable, my address is 12 Lake Road Chennai",
  "Order milk to pincode 600001",
  "Order milk, paying from asha@okaxis",
  "Order milk with upi id asha.k@okaxis",
  "Fill the bank form with account number 1234567890123 and ifsc HDFC0001234",
  "Fill the tax form with PAN ABCDE1234F",
  "Fill the form with aadhaar 1234 5678 9012",
  "Fill the form with my aadhaar number is 1234-5678-9012",
  "Apply for the Python developer job, name Asha Kumar, phone 9876543210",
  "Apply for the Python developer job as asha@example.com",
  "Draft an email to Ravi Das about the timetable",
  "Draft an email to ravi@example.com about the timetable",
  "Draft a message to Ravi Das",
  "Apply for leave for Asha Kumar from 3 Jan to 5 Jan",
  "Apply for leave from 3 Jan to 5 Jan, contact 9876543210",
  "Register for CS401 for student Asha Kumar",
  "Book a room for Asha Kumar, 98765 43210, asha@example.com, in Mumbai from 24 Dec to 25 Dec",
];

describe("private details in the request", () => {
  it.each(PRIVATE)("never sends them: %s", async (q) => {
    const { body, p } = await sent(q);
    expect(p.questions).toEqual([]); expect(p.goals).toHaveLength(1);
    expect(body).not.toBe(""); expect(body).not.toMatch(LEAK);
  });
  it("keeps the values for the form under their field names", () => {
    const p = A.parseRequest("Book a hotel for Asha Kumar and Ravi Das, 98765 43210, asha@example.com in Mumbai");
    expect(p.goals[0]).toMatchObject({ resource: "hotel in Mumbai", params: { fullName: "Asha Kumar", fullName2: "Ravi Das", phone: "98765 43210", email: "asha@example.com" } });
    expect(p.kept).toEqual(expect.arrayContaining(["fullName", "fullName2", "phone", "email"])); expect(p.text).toContain("Asha Kumar");
  });
  it.each([
    ["Book 2 tickets for Avengers: Doomsday in Chennai for tomorrow", "2 tickets for Avengers: Doomsday in Chennai for tomorrow"],
    ["Book a flight from Chennai to Mumbai for 2 adults", "flight from Chennai to Mumbai for 2 adults"],
    ["Book a flight to New Delhi", "flight to New Delhi"],
    ["Book a flight to Navi Mumbai on 24 Dec", "flight to Navi Mumbai on 24 Dec"],
    ["Book a hotel in Mumbai from 24 Dec to 25 Dec", "hotel in Mumbai from 24 Dec to 25 Dec"],
    ["Book a hotel for New Year in Goa", "hotel for New Year in Goa"],
    ["Book a train ticket from Chennai to Mumbai in 3AC", "train ticket from Chennai to Mumbai in 3AC"],
    ["Book a bus from Chennai to Bangalore with 2 seats", "bus from Chennai to Bangalore with 2 seats"],
    ["Buy a Sony WH-1000XM5 under 25000", "Sony WH-1000XM5 under 25000"],
    ["Order chicken biryani from Paradise", "chicken biryani from Paradise"],
    ["Order milk, bread and eggs", "milk, bread and eggs"],
    ["Book a dermatologist appointment in Chennai", "dermatologist appointment in Chennai"],
    ["Apply for the Python developer job", "Python developer job"],
    ["Register for CS401", "CS401"],
  ])("leaves a normal request alone: %s", (q, resource) => {
    const p = A.parseRequest(q); expect(p.goals[0]?.resource).toBe(resource); expect(p.goals[0]?.params).toEqual({}); expect(p.kept).toEqual([]);
  });
  it("shows a saved value by its name only, without touching longer words", async () => {
    const { body } = await sent("Book a flight from Chennai to Goa", { city: "Chennai", town: "Goa", nick: "one" });
    expect(body).toContain("flight from [profile.city] to [profile.town]"); expect(body).not.toContain("Chennai");
    expect(body).toContain("Goals:");
  });
  it("does not split a title such as Dr.", () => {
    expect(A.parseRequest("Book an appointment with Dr. Selva for Asha Kumar").goals.map((g) => g.resource)).toEqual(["appointment with Dr. Selva"]);
  });
  it("still removes passwords and keeps a PIN code apart", () => {
    const p = A.parseRequest("Order milk, pin code 600001, password: Hunter#22");
    expect(p.text).not.toContain("Hunter"); expect(p.goals[0]?.params["pinCode"]).toBe("600001");
  });
});
