import { DEFAULT_LIMITS } from "../core/config.js";
import { proposalSchema } from "../core/schema.js";
import type { PlannerInput } from "../core/planner-input.js";
import { checkUrl } from "../core/url.js";
import { SYSTEM_PROMPT, userPrompt } from "./prompt.js";

export type ProviderId = "anthropic" | "openai" | "gemini" | "groq" | "compatible";

export interface ModelConfig {
  readonly provider: ProviderId;
  readonly model: string;
  readonly apiKey: string;
  /** Required for "compatible" only. HTTPS, or a loopback address for a local model. */
  readonly baseUrl?: string;
}

export type ModelErrorCode = "AUTH" | "RATE_LIMIT" | "NETWORK" | "TIMEOUT" | "REFUSED" | "TRUNCATED" | "BAD_OUTPUT" | "REJECTED" | "UNAVAILABLE";
export class ModelError extends Error {
  constructor(readonly code: ModelErrorCode, readonly status?: number, readonly retryAfterMs?: number) { super(`Model error: ${code}`); }
}

export interface ModelReply { readonly output: unknown; readonly tokens: number }
export interface Planner {
  readonly name: string;
  propose(input: PlannerInput, signal: AbortSignal): Promise<ModelReply>;
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export const DEFAULT_MODELS: Readonly<Record<ProviderId, string>> = {
  anthropic: "claude-opus-5-6", openai: "", gemini: "", groq: "openai/gpt-oss-120b", compatible: "",
};
const HOSTS = {
  anthropic: "https://api.anthropic.com", openai: "https://api.openai.com", gemini: "https://generativelanguage.googleapis.com",
  groq: "https://api.groq.com/openai/v1",
} as const;

const LOOPBACK = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

export function providerBase(c: ModelConfig): string {
  if (c.provider !== "compatible") return HOSTS[c.provider];
  const raw = (c.baseUrl ?? "").replace(/\/+$/, "");
  let origin: string;
  try { origin = new URL(raw).origin; } catch { throw new ModelError("REJECTED"); }
  const r = checkUrl(raw, LOOPBACK.test(origin) ? { exempt: [origin] } : {});
  // A custom HTTPS port is normal for self-hosted gateways, so only that rule is relaxed.
  if (!r.ok && !(r.reason === "PORT" && raw.startsWith("https:"))) throw new ModelError("REJECTED");
  return raw;
}

const rec = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

export function parseJsonObject(text: string): unknown {
  const t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try { return JSON.parse(t); } catch { throw new ModelError("BAD_OUTPUT"); }
}

interface Shape {
  url: string;
  headers: Record<string, string>;
  body: unknown;
  read(json: Record<string, unknown>): { text: string; tokens: number };
}

/** Gemini 3 and later think at a high level unless told otherwise, which can take minutes for one small step. */
const thinks = (model: string): boolean => /^(models\/)?gemini-([3-9]|\d{2,})\b/i.test(model);

/** `plain` leaves out optional Gemini settings that this model refused: 1 the answer format, 2 also the thinking level. */
function shape(c: ModelConfig, system: string, user: string, schema: object | null, plain: number): Shape {
  const base = providerBase(c);
  if (c.provider === "anthropic") {
    return {
      url: `${base}/v1/messages`,
      headers: { "x-api-key": c.apiKey, "anthropic-version": "2026-10-21", "anthropic-dangerous-direct-browser-access": "true" },
      body: {
        model: c.model, max_tokens: 16_000, system, messages: [{ role: "user", content: user }],
        ...(schema ? { output_config: { format: { type: "json_schema", schema } } } : {}),
      },
      read(j) {
        const u = rec(j["usage"]);
        const tokens = num(u["input_tokens"]) + num(u["output_tokens"]) + num(u["cache_read_input_tokens"]) + num(u["cache_creation_input_tokens"]);
        const stop = j["stop_reason"];
        if (stop === "refusal") throw new ModelError("REFUSED");
        if (stop === "max_tokens") throw new ModelError("TRUNCATED");
        if (stop !== "end_turn") throw new ModelError("BAD_OUTPUT");
        return { text: arr(j["content"]).map(rec).filter((b) => b["type"] === "text").map((b) => String(b["text"])).join(""), tokens };
      },
    };
  }
  if (c.provider === "gemini") {
    return {
      url: `${base}/v1beta/models/${encodeURIComponent(c.model)}:generateContent`,
      headers: { "x-goog-api-key": c.apiKey },
      body: {
        systemInstruction: { parts: [{ text: system }] }, contents: [{ role: "user", parts: [{ text: user }] }],
        generationConfig: {
          ...(schema ? { responseMimeType: "application/json", ...(plain < 1 ? { responseJsonSchema: schema } : {}) } : {}),
          ...(plain < 2 && thinks(c.model) ? { thinkingConfig: { thinkingLevel: "LOW" } } : {}),
        },
      },
      read(j) {
        const cand = rec(arr(j["candidates"])[0]);
        const why = cand["finishReason"];
        if (why === "MAX_TOKENS") throw new ModelError("TRUNCATED");
        if (why !== "STOP") throw new ModelError("REFUSED");
        const text = arr(rec(cand["content"])["parts"]).map(rec).filter((p) => p["thought"] !== true).map((p) => String(p["text"] ?? "")).join("");
        return { text, tokens: num(rec(j["usageMetadata"])["totalTokenCount"]) };
      },
    };
  }
  return {
    url: c.provider === "openai" ? `${base}/v1/chat/completions` : `${base}/chat/completions`,
    headers: c.apiKey ? { authorization: `Bearer ${c.apiKey}` } : {},
    body: {
      model: c.model, messages: [{ role: "system", content: system }, { role: "user", content: user }],
      ...(schema && (c.provider === "openai" || (c.provider === "groq" && c.model.startsWith("openai/gpt-oss-"))) ? { response_format: { type: "json_schema", json_schema: { name: "proposal", strict: true, schema } } } : {}),
    },
    read(j) {
      const choice = rec(arr(j["choices"])[0]);
      const msg = rec(choice["message"]);
      if (choice["finish_reason"] === "length") throw new ModelError("TRUNCATED");
      if (choice["finish_reason"] === "content_filter" || typeof msg["refusal"] === "string") throw new ModelError("REFUSED");
      if (typeof msg["content"] !== "string") throw new ModelError("BAD_OUTPUT");
      return { text: msg["content"], tokens: num(rec(j["usage"])["total_tokens"]) };
    },
  };
}

async function call(c: ModelConfig, system: string, user: string, schema: object | null, doFetch: FetchLike, signal: AbortSignal, timeoutMs: number, plain = 0): Promise<{ text: string; tokens: number }> {
  if (!c.model) throw new ModelError("REJECTED");
  const s = shape(c, system, user, schema, plain);
  const ctl = new AbortController();
  let timedOut = false;
  const stop = (): void => ctl.abort();
  signal.addEventListener("abort", stop, { once: true });
  if (signal.aborted) stop();
  const timer = setTimeout(() => { timedOut = true; ctl.abort(); }, timeoutMs);
  try {
    // Never follow a redirect: it could carry the key and page data to another host.
    const res = await doFetch(s.url, {
      method: "POST", headers: { "content-type": "application/json", ...s.headers }, body: JSON.stringify(s.body),
      signal: ctl.signal, redirect: "error", credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store",
    });
    if (!res.ok) {
      // The body can repeat the request, so it is neither read nor logged.
      if (res.status === 401 || res.status === 403) throw new ModelError("AUTH", res.status);
      if (res.status === 429) {
        const s = Number(res.headers?.get("retry-after") || NaN);
        throw new ModelError("RATE_LIMIT", 429, Number.isFinite(s) ? s * 1000 : undefined);
      }
      throw new ModelError(res.status >= 500 ? "UNAVAILABLE" : "REJECTED", res.status);
    }
    const json: unknown = await res.json().catch((e: unknown) => { if (ctl.signal.aborted) throw e; throw new ModelError("BAD_OUTPUT"); });
    return s.read(rec(json));
  } catch (e) {
    if (e instanceof ModelError) throw e;
    if (signal.aborted) throw e;
    throw new ModelError(timedOut ? "TIMEOUT" : "NETWORK");
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
  }
}

const pause = (ms: number, signal: AbortSignal): Promise<void> => new Promise((ok, no) => {
  const stop = (): void => { clearTimeout(t); no(new Error("aborted")); };
  const t = setTimeout(() => { signal.removeEventListener("abort", stop); ok(); }, ms);
  if (signal.aborted) stop(); else signal.addEventListener("abort", stop, { once: true });
});

export function createPlanner(c: ModelConfig, opt: { fetch?: FetchLike; timeoutMs?: number; waitMs?: number } = {}): Planner {
  const doFetch: FetchLike = opt.fetch ?? ((u, i) => fetch(u, i));
  /** Kept for the whole task, so a refused setting costs one request only. */
  let plain = 0;
  return {
    name: `${c.provider}/${c.model}`,
    async propose(input, signal) {
      let slow = 0;
      for (let tries = 0; ; tries++) {
        try {
          const r = await call(c, SYSTEM_PROMPT, userPrompt(input), proposalSchema(input), doFetch, signal, opt.timeoutMs ?? DEFAULT_LIMITS.modelTimeoutMs, plain);
          return { output: parseJsonObject(r.text), tokens: r.tokens };
        } catch (e) {
          // Some providers answer 400 when the model's own output broke the schema. The next try is usually fine.
          if (e instanceof ModelError && e.code === "REJECTED" && e.status === 400 && tries < 2) { plain++; await pause(Math.min(opt.waitMs ?? 300, 300), signal); continue; }
          // A slow or overloaded provider often answers the second time. A proposal has no effect, so asking again is safe.
          if (e instanceof ModelError && (e.code === "TIMEOUT" || e.code === "UNAVAILABLE") && slow++ < 1) { await pause(opt.waitMs ?? 1000, signal); continue; }
          // A proposal has no effect, so asking again after a short limit is safe. A long limit is reported.
          const ms = e instanceof ModelError && e.code === "RATE_LIMIT" ? e.retryAfterMs ?? opt.waitMs ?? 15_000 : Infinity;
          if (ms > 65_000 || tries >= 3) throw e;
          await pause(ms + 250, signal);
        }
      }
    },
  };
}

/** Setup check. Sends no user or page data. */
export async function testModel(c: ModelConfig, opt: { fetch?: FetchLike; timeoutMs?: number } = {}): Promise<void> {
  const ask = (plain: number): Promise<{ text: string }> => call(c, "Reply with JSON only.", 'Reply with exactly {"ok":true}', null, opt.fetch ?? ((u, i) => fetch(u, i)), new AbortController().signal, opt.timeoutMs ?? DEFAULT_LIMITS.modelTimeoutMs, plain);
  const r = await ask(0).catch((e: unknown) => { if (c.provider === "gemini" && e instanceof ModelError && e.status === 400) return ask(2); throw e; });
  if (rec(parseJsonObject(r.text))["ok"] !== true) throw new ModelError("BAD_OUTPUT");
}
