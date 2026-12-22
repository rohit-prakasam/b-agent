import { expect, it } from "vitest";
import * as A from "../src/index.js";

const action = {} as A.ActionSummary;
const setup = () => { let v = A.NEW_VIEW; const c = new AbortController(); return { port: A.createUserPort((f) => { v = f(v); }, c.signal), view: () => v, stop: () => c.abort() }; };
it("stopping a question is never an approval", async () => { const s = setup(); const p = s.port.approve(action, new AbortController().signal); s.stop(); await expect(p).rejects.toThrow("stopped"); expect(s.view().ask).toBeNull(); });
it("a late press signal cannot close a later question", async () => {
  const s = setup(); let press = () => {}; const p = s.port.press(action, new Promise((r) => { press = r; }), new AbortController().signal);
  (s.view().ask as Extract<A.Ask, { kind: "press" }>).answer("cancel"); expect(await p).toBe("cancel");
  void s.port.approve(action, new AbortController().signal).catch(() => undefined); press(); await Promise.resolve(); await Promise.resolve();
  expect(s.view().ask?.kind).toBe("approve");
});
it("explains every status and never shows a raw code", () => { for (const t of Object.values(A.STATUS_TEXT)) expect(t).toMatch(/^[A-Z][^_]+$/); expect(A.reasonText("X_Y")).not.toContain("_"); });
