import type { PrivateKeyAccount } from "viem/accounts";
import type { SignedAction } from "../src/constants.js";
import {
  SIGNED_REQUEST_DOMAIN,
  SIGNED_REQUEST_TYPES,
  buildSignedRequestMessage,
} from "../src/middleware/auth.js";

export interface SignedCall {
  method: string;
  path: string;
  action: SignedAction;
  resource?: string;
  body?: unknown;
  timestamp?: number;
}

export async function fetchNonce(base: string, address: string) {
  const res = await fetch(`${base}/v1/nonces/${address}`);
  return ((await res.json()) as { nonce: string }).nonce;
}

/** The exact headers a client would send for `call`. */
export async function signHeaders(
  base: string,
  account: PrivateKeyAccount,
  call: SignedCall,
  nonce?: string,
) {
  nonce ??= await fetchNonce(base, account.address);
  const timestamp = call.timestamp ?? Date.now();
  const signature = await account.signTypedData({
    domain: SIGNED_REQUEST_DOMAIN,
    types: SIGNED_REQUEST_TYPES,
    primaryType: "SignedRequest",
    message: buildSignedRequestMessage({
      action: call.action,
      resource: call.resource ?? "",
      body: call.body,
      nonce,
      timestamp,
    }),
  });
  return {
    "content-type": "application/json",
    "x-user-address": account.address,
    "x-nonce": nonce,
    "x-timestamp": String(timestamp),
    "x-signature": signature,
  };
}

/** Signs `call` and sends it; `sentBody` lets a test send something other than what was signed. */
export async function signedFetch(
  base: string,
  account: PrivateKeyAccount,
  call: SignedCall,
  sentBody: unknown = call.body,
) {
  return fetch(`${base}${call.path}`, {
    method: call.method,
    headers: await signHeaders(base, account, call),
    body: sentBody === undefined ? undefined : JSON.stringify(sentBody),
  });
}
