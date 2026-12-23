import { NEEDS_APPROVAL, type Context, type Decision, type Goal, type Proposal, type Verdict } from "./types.js";

/**
 * The only place where permission is decided. Order matters: a denial always
 * comes before a question to the user, so an out-of-scope action is never offered.
 */
export function decide(goals: ReadonlyMap<string, Goal>, proposal: Proposal, ctx: Context): Decision {
  const result = (verdict: Verdict, reason: string): Decision => ({ verdict, reason });

  if (!ctx.servicesOk) return result("DENY", "SERVICE_UNAVAILABLE");
  if (proposal.viewId !== ctx.currentView) return result("REFRESH", "STALE_VIEW");
  if (!ctx.originOk || !ctx.accountOk) return result("DENY", "BINDING_MISMATCH");

  const goal = goals.get(proposal.goalId);
  if (!goal || goal.operation !== proposal.operation || goal.resource !== proposal.resource) {
    return result("DENY", "OUT_OF_SCOPE");
  }
  if (!ctx.valuesTrusted) return result("DENY", "UNTRUSTED_VALUE");
  if (ctx.controlEffect === "forbidden") return result("DENY", "OUT_OF_SCOPE");
  if (ctx.deniedByProfile) return result("DENY", "PROFILE_DENIED");

  if (proposal.step !== "act") {
    if (ctx.controlEffect === "consequential") return result("DENY", "EFFECT_MISMATCH");
    if (ctx.controlEffect === "unknown") return result("HAND_OFF", "EFFECT_UNKNOWN");
    if (ctx.releaseNeeded && !ctx.releaseGranted) return result("REQUEST_RELEASE", "RELEASE_REQUIRED");
    return result("ALLOW", "IN_SCOPE");
  }

  if (ctx.unresolvedWrite) return result("DENY", "PENDING_EFFECT");
  const facts = Object.values(ctx.prerequisites);
  if (facts.includes(false)) return result("DENY", "PREREQUISITE_FAILED");
  if (ctx.evidence === "L3") return result("HAND_OFF", "EFFECT_UNKNOWN");
  if (facts.includes(null)) return result("REFRESH", "PREREQUISITE_UNKNOWN");
  if (ctx.releaseNeeded && !ctx.releaseGranted) return result("REQUEST_RELEASE", "RELEASE_REQUIRED");
  if (NEEDS_APPROVAL.has(goal.operation) || ctx.controlEffect === "consequential") {
    // A saved wallet can charge as soon as "Recharge" is pressed, so only the user presses it.
    const agentMayPress = (ctx.requestInspectable || ctx.evidence === "L1") && goal.operation !== "PAY_BILL";
    return agentMayPress && !ctx.pageQuarantined
      ? result("CONFIRM", "APPROVAL_REQUIRED")
      : result("HAND_OFF", "USER_PRESS_REQUIRED");
  }
  return result("ALLOW", "IN_SCOPE");
}

/** Payments are never performed by the apps. Only the PS-11 profile may pay the named fee. */
export const profileFor = (url: string): "general" | "ps11" => {
  // The address of the PS-11 student portal. There the user pays a named fee by pressing the button.
  try { return /^\/r\/[0-9a-f]{16}(\/|$)/.test(new URL(url).pathname) ? "ps11" : "general"; } catch { return "general"; }
};
export function deniedByProfile(profile: "general" | "ps11", goal: Goal): boolean {
  return profile === "general" && goal.operation === "PAY_FEE";
}
