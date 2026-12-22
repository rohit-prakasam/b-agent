export type UrlCheck =
  | { readonly ok: true; readonly origin: string; readonly displayHost: string }
  | { readonly ok: false; readonly reason: "INVALID" | "SCHEME" | "USERINFO" | "PORT" | "PRIVATE" | "NOT_APPROVED" };

export interface UrlRules {
  /** Exact origins approved for this task. Omit to check general safety only. */
  readonly approved?: readonly string[];
  /** Exact origins exempt from the scheme, port and private-address rules, such as a local demo portal. */
  readonly exempt?: readonly string[];
}

function privateV4(host: string): boolean {
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
  if (!m) return false;
  const a = Number(m[1]), b = Number(m[2]), c = Number(m[3]);
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 192 && b === 0 && c === 0) || (a === 198 && (b === 18 || b === 19));
}

/** Host as produced by a WHATWG URL parser. */
export function isPrivateHost(host: string): boolean {
  if (host.startsWith("[")) {
    // Public IPv6 is 2000::/3. Everything else is local, reserved or mapped.
    return !/^\[[23][0-9a-f]{3}:/i.test(host) || /^\[2002:/i.test(host) || /^\[2001:(0:|:)/i.test(host);
  }
  const h = host.replace(/\.$/, "");
  return privateV4(h) || h === "localhost" || !h.includes(".") ||
    /\.(localhost|local|internal|lan|home|corp|test|invalid|onion|arpa)$/.test(h);
}

export function checkUrl(raw: string, rules: UrlRules = {}): UrlCheck {
  let u: URL;
  try { u = new URL(raw); } catch { return { ok: false, reason: "INVALID" }; }
  if (u.username || u.password) return { ok: false, reason: "USERINFO" };
  if (!(rules.exempt ?? []).includes(u.origin)) {
    if (u.protocol !== "https:") return { ok: false, reason: "SCHEME" };
    if (u.port !== "") return { ok: false, reason: "PORT" };
    if (isPrivateHost(u.hostname)) return { ok: false, reason: "PRIVATE" };
  }
  if (rules.approved && !rules.approved.includes(u.origin)) return { ok: false, reason: "NOT_APPROVED" };
  return { ok: true, origin: u.origin, displayHost: u.host };
}
