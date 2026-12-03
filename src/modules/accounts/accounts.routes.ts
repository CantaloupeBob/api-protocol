import { Router } from "express";
import { z } from "zod";
import { AddressSchema } from "../../lib/schemas.js";
import { parse } from "../../middleware/validate.js";
import * as accounts from "./accounts.service.js";

export const accountsRouter = Router();

const ListQuerySchema = z.object({ ownerAddress: AddressSchema });

// GET /v1/accounts?ownerAddress=0x… → { accounts: [...] }  (served from the Ponder index, re-verified on-chain)
accountsRouter.get("/", async (req, res) => {
  const { ownerAddress } = parse(ListQuerySchema, req.query);
  res.json({ accounts: await accounts.listAccounts(ownerAddress) });
});
