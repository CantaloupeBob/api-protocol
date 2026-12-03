import { getAddress, isAddress, isHex } from "viem";
import type { Hex } from "viem";
import { z } from "zod";
import { DECIMAL_STRING_PATTERN } from "../constants.js";

/** Any-case address, normalised to checksum form. */
export const AddressSchema = z
  .string()
  .refine(isAddress, "Invalid Ethereum address")
  .transform((v) => getAddress(v));

export const SignatureSchema = z.custom<Hex>(
  (v) => typeof v === "string" && isHex(v),
  "Invalid signature",
);

export const UuidParamsSchema = z.object({ id: z.uuid() });
export const UserAddressParamsSchema = z.object({ userAddress: AddressSchema });
export const AccountAddressQuerySchema = z.object({ accountAddress: AddressSchema });

/** Exact positive decimal string (money and sizes are never JSON numbers). */
export const PositiveDecimalSchema = z
  .string()
  .regex(DECIMAL_STRING_PATTERN, "Must be a positive decimal string")
  .refine((v) => Number(v) > 0, "Must be greater than 0");
