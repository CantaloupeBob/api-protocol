import { Router } from "express";
import { SIGNED_ACTIONS } from "../../constants.js";
import { authUser, paramId, requireSignature } from "../../middleware/auth.js";
import { parse } from "../../middleware/validate.js";
import { UuidParamsSchema } from "../../lib/schemas.js";
import {
  CreateTriggerBodySchema,
  ListTriggersQuerySchema,
  UpdateTriggerBodySchema,
} from "./triggers.schemas.js";
import * as triggers from "./triggers.service.js";

export const triggersRouter = Router();

// GET /v1/triggers?userAddress=0x…&accountAddress=0x…&status=active
triggersRouter.get("/", async (req, res) => {
  const { userAddress, accountAddress, status } = parse(ListTriggersQuerySchema, req.query);
  res.json({ triggers: await triggers.listTriggers(userAddress, status, accountAddress) });
});

// GET /v1/triggers/:id
triggersRouter.get("/:id", async (req, res) => {
  const { id } = parse(UuidParamsSchema, req.params);
  res.json({ trigger: await triggers.getTrigger(id) });
});

// POST /v1/triggers
triggersRouter.post("/", requireSignature(SIGNED_ACTIONS.triggerCreate), async (req, res) => {
  const body = parse(CreateTriggerBodySchema, req.body);
  res.status(201).json({ trigger: await triggers.createTrigger(authUser(req), body) });
});

// PATCH /v1/triggers/:id
triggersRouter.patch(
  "/:id",
  requireSignature(SIGNED_ACTIONS.triggerUpdate, paramId),
  async (req, res) => {
    const { id } = parse(UuidParamsSchema, req.params);
    const body = parse(UpdateTriggerBodySchema, req.body);
    res.json({ trigger: await triggers.updateTrigger(id, authUser(req), body) });
  },
);

// DELETE /v1/triggers/:id
triggersRouter.delete(
  "/:id",
  requireSignature(SIGNED_ACTIONS.triggerDelete, paramId),
  async (req, res) => {
    const { id } = parse(UuidParamsSchema, req.params);
    res.json({ trigger: await triggers.deleteTrigger(id, authUser(req)) });
  },
);
