import { Router } from "express";
import { SIGNED_ACTIONS } from "../../constants.js";
import { authUser, paramId, requireSignature } from "../../middleware/auth.js";
import { parse } from "../../middleware/validate.js";
import { AccountAddressQuerySchema, UuidParamsSchema } from "../../lib/schemas.js";
import { CreateAgentBodySchema } from "./agents.schemas.js";
import * as agents from "./agents.service.js";

export const agentsRouter = Router();

// GET /v1/agents?accountAddress=0x… — the Account's active agent and its Hyperliquid approval state
agentsRouter.get("/", async (req, res) => {
  const { accountAddress } = parse(AccountAddressQuerySchema, req.query);
  res.json({ agent: await agents.getActiveAgent(accountAddress) });
});

// POST /v1/agents — generate an agent for an Account the caller owns; returns its address and name
agentsRouter.post("/", requireSignature(SIGNED_ACTIONS.agentCreate), async (req, res) => {
  const { accountAddress } = parse(CreateAgentBodySchema, req.body);
  res.status(201).json({ agent: await agents.createAgent(authUser(req), accountAddress) });
});

// DELETE /v1/agents/:id — destroy the stored key and cancel its triggers
agentsRouter.delete(
  "/:id",
  requireSignature(SIGNED_ACTIONS.agentDelete, paramId),
  async (req, res) => {
    const { id } = parse(UuidParamsSchema, req.params);
    res.json({ agent: await agents.deleteAgent(id, authUser(req)) });
  },
);
