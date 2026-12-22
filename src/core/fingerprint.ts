import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

export type Json = string | number | boolean | null | readonly Json[] | { readonly [k: string]: Json };

/** RFC 8785 canonical JSON for the value types we use. */
export function canonicalJson(v: Json): string {
  if (v === null || typeof v === "boolean" || typeof v === "string") return JSON.stringify(v);
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new TypeError("non-finite number");
    return JSON.stringify(v);
  }
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  const o = v as { readonly [k: string]: Json };
  return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k] as Json)}`).join(",")}}`;
}

export const digest = (v: Json): string => bytesToHex(sha256(utf8ToBytes(canonicalJson(v))));
