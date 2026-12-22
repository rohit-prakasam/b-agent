import type { SiteAdapter } from "../core/effects.js";
import { mentions } from "../core/text.js";

/** Reviewed adapter for the project's own demo portal, the only L1 site in version 1. */
export function demoPortalAdapter(origin: string): SiteAdapter {
  return {
    id: "demo-portal@1", origin,
    covers(goal, c, snap) {
      const page = new URL(snap.url);
      if (goal.operation === "SUBMIT_FORM") {
        return page.origin === origin && page.pathname === "/admission/9" && c.kind === "submit" && c.label === "Submit application" && c.form?.method === "post" && !c.form.scripted &&
          c.form.action === `${origin}/admission/9` && c.form.fieldNames.length === 0;
      }
      if (goal.operation !== "REGISTER_COURSE" || page.origin !== origin || !/\/courses(\.html)?$/.test(page.pathname) || !c.form) return false;
      const action = new URL(c.form.action);
      const rec = snap.records.find((r) => r.ref === c.recordRef);
      return c.kind === "submit" && c.label === "Register" && c.form.method === "post" && !c.form.scripted &&
        action.origin === origin && action.pathname === "/register" && c.form.fieldNames.join() === "course" &&
        // Chrome re-sorts object keys when it returns script results, so never rely on column order.
        rec !== undefined && mentions(rec.cells["Code"] ?? "", goal.resource);
    },
    savesDraft(c, snap) {
      const page = new URL(snap.url);
      return page.origin === origin && /^\/admission\/[1-8]$/.test(page.pathname) && c.kind === "submit" && c.label === "Next" && c.form?.method === "post" && !c.form.scripted && c.form.action === origin + page.pathname;
    },
  };
}
