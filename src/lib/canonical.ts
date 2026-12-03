import { keccak256, toHex } from "viem";

/** Deterministic JSON: object keys sorted recursively, undefined dropped. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_k, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : v,
  );
}

/** keccak256 over the canonical JSON of a request body. */
export function hashPayload(value: unknown): `0x${string}` {
  return keccak256(toHex(canonicalJson(value ?? {})));
}
