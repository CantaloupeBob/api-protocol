import express from "express";
import { API_PREFIX, JSON_BODY_LIMIT } from "./constants.js";
import cors from "cors";
import helmet from "helmet";
import { config } from "./config.js";
import { AUTH_HEADERS } from "./constants.js";
import { errorHandler, notFoundHandler } from "./middleware/error.js";
import { accountsRouter } from "./modules/accounts/accounts.routes.js";
import { agentsRouter } from "./modules/agents/agents.routes.js";
import { commandsRouter } from "./modules/commands/commands.routes.js";
import { faucetRouter } from "./modules/faucet/faucet.routes.js";
import { noncesRouter } from "./modules/nonces/nonces.routes.js";
import { triggersRouter } from "./modules/triggers/triggers.routes.js";

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  const corsEnabled = config.corsOrigins.length > 0;
  // helmet's default same-origin resource policy would block the browser from reading cross-origin API responses.
  app.use(helmet(corsEnabled ? { crossOriginResourcePolicy: { policy: "cross-origin" } } : undefined));
  if (corsEnabled) {
    app.use(
      cors({
        origin: config.corsOrigins,
        methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
        // The auth headers are non-simple, so browsers preflight every signed request.
        allowedHeaders: ["content-type", ...Object.values(AUTH_HEADERS)],
        maxAge: 600,
      }),
    );
  }
  app.use(express.json({ limit: JSON_BODY_LIMIT }));

  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  const v1 = express.Router();
  v1.use("/nonces", noncesRouter);
  v1.use("/accounts", accountsRouter);
  v1.use("/agents", agentsRouter);
  v1.use("/commands", commandsRouter);
  v1.use("/faucet", faucetRouter);
  v1.use("/triggers", triggersRouter);
  app.use(API_PREFIX, v1);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
