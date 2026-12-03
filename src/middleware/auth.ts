import type { NextFunction, Request, Response } from "express";
import { verifyTypedData, type Address, type Hex } from "viem";
import { z } from "zod";
import {
  AUTH_HEADERS,
  EIP712_DOMAIN_NAME,
  EIP712_DOMAIN_VERSION,
  SIGNATURE_MAX_AGE_MS,
  type SignedAction,
} from "../constants.js";
import { AppError } from "../lib/errors.js";
import { hashPayload } from "../lib/canonical.js";
import { AddressSchema, SignatureSchema } from "../lib/schemas.js";
import { consumeNonce } from "../modules/nonces/nonces.service.js";

/**
 * EIP-712 request authentication.
 *
 * The client sends X-User-Address, X-Nonce, X-Timestamp (unix ms) and
 * X-Signature, where the signature covers:
 *   SignedRequest(string action, string resource, bytes32 payloadHash,
 *                 string nonce, uint256 timestamp)
 *  - action:      e.g. "trigger:update" (fixed per route)
 *  - resource:    the target id for update/delete routes, "" otherwise
 *  - payloadHash: keccak256(canonicalJson(body)) — binds the signature to the body
 */
export const SIGNED_REQUEST_TYPES = {
  SignedRequest: [
    { name: "action", type: "string" },
    { name: "resource", type: "string" },
    { name: "payloadHash", type: "bytes32" },
    { name: "nonce", type: "string" },
    { name: "timestamp", type: "uint256" },
  ],
} as const;

/**
 * Deliberately no `chainId`: wallets refuse to sign typed data whose domain chainId differs from the connected
 * chain, and this API isn't tied to one chain (the signer is the Account owner on HyperEVM, but nothing here is
 * submitted on-chain). Replay protection comes from the server-issued single-use nonce, the timestamp, the action
 * and the payload hash, not from the chain id.
 */
export const SIGNED_REQUEST_DOMAIN = {
  name: EIP712_DOMAIN_NAME,
  version: EIP712_DOMAIN_VERSION,
} as const;

const AuthHeadersSchema = z.object({
  [AUTH_HEADERS.address]: AddressSchema,
  [AUTH_HEADERS.nonce]: z.string().min(1),
  [AUTH_HEADERS.timestamp]: z.coerce.number().int().positive(),
  [AUTH_HEADERS.signature]: SignatureSchema,
});

declare module "express-serve-static-core" {
  interface Request {
    auth?: { userAddress: Address };
  }
}

export function buildSignedRequestMessage(p: {
  action: SignedAction;
  resource: string;
  body: unknown;
  nonce: string;
  timestamp: number;
}) {
  const { body, timestamp, ...rest } = p;
  return { ...rest, payloadHash: hashPayload(body), timestamp: BigInt(timestamp) };
}

/** Resource extractor for routes targeting `/:id`. */
export const paramId = (req: Request) => String(req.params.id ?? "");

export function requireSignature(
  action: SignedAction,
  resource: (req: Request) => string = () => "",
) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    const headers = AuthHeadersSchema.safeParse(req.headers);
    if (!headers.success) {
      throw AppError.unauthorized(
        "Missing or invalid auth headers (X-User-Address, X-Nonce, X-Timestamp, X-Signature)",
      );
    }
    const h = headers.data;
    const userAddress = h[AUTH_HEADERS.address];
    const timestamp = h[AUTH_HEADERS.timestamp];

    if (Math.abs(Date.now() - timestamp) > SIGNATURE_MAX_AGE_MS) {
      throw AppError.unauthorized("Signature expired");
    }

    const valid = await verifyTypedData({
      address: userAddress,
      domain: SIGNED_REQUEST_DOMAIN,
      types: SIGNED_REQUEST_TYPES,
      primaryType: "SignedRequest",
      message: buildSignedRequestMessage({
        action,
        resource: resource(req),
        body: req.body,
        nonce: h[AUTH_HEADERS.nonce],
        timestamp,
      }),
      signature: h[AUTH_HEADERS.signature] as Hex,
    }).catch(() => false);
    if (!valid) throw AppError.unauthorized("Invalid signature");

    // Only burn the nonce once the signature is proven, so third parties
    // can't invalidate a user's pending nonce.
    if (!(await consumeNonce(userAddress, h[AUTH_HEADERS.nonce]))) {
      throw AppError.unauthorized("Invalid, used or expired nonce");
    }

    req.auth = { userAddress };
    next();
  };
}

export function authUser(req: Request): Address {
  if (!req.auth) throw AppError.unauthorized("Not authenticated");
  return req.auth.userAddress;
}
