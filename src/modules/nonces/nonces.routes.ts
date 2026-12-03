import { Router } from "express";
import { parse } from "../../middleware/validate.js";
import { UserAddressParamsSchema } from "../../lib/schemas.js";
import { issueNonce } from "./nonces.service.js";

export const noncesRouter = Router();

// GET /v1/nonces/:userAddress → { nonce }
noncesRouter.get("/:userAddress", async (req, res) => {
  const { userAddress } = parse(UserAddressParamsSchema, req.params);
  res.json({ nonce: await issueNonce(userAddress) });
});
