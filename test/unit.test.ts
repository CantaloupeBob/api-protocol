import sodium from "libsodium-wrappers";
import { beforeAll, describe, expect, it } from "vitest";
import { canonicalJson } from "../src/lib/canonical.js";
import { decryptSecret, encryptSecret, initCrypto } from "../src/lib/crypto.js";

// The exact string is part of the client contract: clients must produce the same
// bytes to compute the payloadHash they sign.
describe("canonicalJson", () => {
  it("sorts keys recursively and keeps array order", () => {
    expect(canonicalJson({ b: 1, a: { d: [{ z: 1, y: 2 }], c: null } })).toBe(
      '{"a":{"c":null,"d":[{"y":2,"z":1}]},"b":1}',
    );
  });
});

describe("envelope encryption", () => {
  const b64 = (b: Uint8Array) =>
    sodium.to_base64(b, sodium.base64_variants.ORIGINAL);

  beforeAll(async () => {
    await sodium.ready;
    await initCrypto(b64(sodium.randombytes_buf(32)));
  });

  it("round-trips, and ciphertext is not the plaintext", () => {
    const secret = "0x" + "ab".repeat(32);
    const env = encryptSecret(secret);
    expect(JSON.stringify(env)).not.toContain(secret);
    expect(decryptSecret(env)).toBe(secret);
  });

  it("rejects tampered ciphertext (authenticated encryption)", () => {
    const env = encryptSecret("secret");
    const bytes = sodium.from_base64(env.encryptedValue, sodium.base64_variants.ORIGINAL);
    bytes[0] = bytes[0]! ^ 1;
    expect(() => decryptSecret({ ...env, encryptedValue: b64(bytes) })).toThrow();
  });

  it("cannot be decrypted under a different master key", async () => {
    const env = encryptSecret("secret");
    await initCrypto(b64(sodium.randombytes_buf(32)));
    expect(() => decryptSecret(env)).toThrow();
  });
});

describe("EIP-712 domain", () => {
  it("has no chainId, so wallets don't have to switch networks to sign", async () => {
    const { SIGNED_REQUEST_DOMAIN } = await import("../src/middleware/auth.js");
    expect(SIGNED_REQUEST_DOMAIN).toEqual({ name: "AgentProtocol", version: "1" });
  });
});
