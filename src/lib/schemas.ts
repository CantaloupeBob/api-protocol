import { getAddress, isAddress, isHex } from "viem";
import type { Hex } from "viem";
import { z } from "zod";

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
