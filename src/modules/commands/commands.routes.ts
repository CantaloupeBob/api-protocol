import { Router } from "express";
import { SIGNED_ACTIONS } from "../../constants.js";
import { UuidParamsSchema } from "../../lib/schemas.js";
import { authUser, requireSignature } from "../../middleware/auth.js";
import { parse } from "../../middleware/validate.js";
import { CreateCommandBodySchema, ListCommandsQuerySchema } from "./commands.schemas.js";
import * as commands from "./commands.service.js";

export const commandsRouter = Router();

// GET /v1/commands?userAddress=0x…&accountAddress=0x…&status=pending&limit=50
commandsRouter.get("/", async (req, res) => {
  const { userAddress, accountAddress, status, limit } = parse(ListCommandsQuerySchema, req.query);
  res.json({ commands: await commands.listCommands(userAddress, { accountAddress, status, limit }) });
});

// GET /v1/commands/:id — poll for the outcome
commandsRouter.get("/:id", async (req, res) => {
  const { id } = parse(UuidParamsSchema, req.params);
  res.json({ command: await commands.getCommand(id) });
});

// POST /v1/commands — queue "open / close / cancel / transfer" for the Account's agent (EIP-712 signed)
commandsRouter.post("/", requireSignature(SIGNED_ACTIONS.commandCreate), async (req, res) => {
  const body = parse(CreateCommandBodySchema, req.body);
  res.status(202).json({ command: await commands.createCommand(authUser(req), body) });
});
