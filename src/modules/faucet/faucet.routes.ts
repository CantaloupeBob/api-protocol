import { Router } from "express";
import { z } from "zod";
import { SIGNED_ACTIONS } from "../../constants.js";
import { AppError } from "../../lib/errors.js";
import { AddressSchema } from "../../lib/schemas.js";
import { authUser, requireSignature } from "../../middleware/auth.js";
import { parse } from "../../middleware/validate.js";
import { drip } from "./faucet.service.js";

export const faucetRouter = Router();

// The recipient is always the signer; `address` may be sent for clarity but must match.
const DripBodySchema = z.strictObject({ address: AddressSchema.optional() });

// POST /v1/faucet → { txHash, amount, nextEligibleAt }
faucetRouter.post("/", requireSignature(SIGNED_ACTIONS.faucetDrip), async (req, res) => {
  const { address } = parse(DripBodySchema, req.body ?? {});
  const user = authUser(req);
  if (address && address !== user) throw AppError.forbidden("The faucet only pays the signer");
  res.json(await drip(user));
});
