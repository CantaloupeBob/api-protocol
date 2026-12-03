import express from "express";
import { API_PREFIX, JSON_BODY_LIMIT } from "./constants.js";
import helmet from "helmet";
import { errorHandler, notFoundHandler } from "./middleware/error.js";
import { agentsRouter } from "./modules/agents/agents.routes.js";
import { noncesRouter } from "./modules/nonces/nonces.routes.js";
import { triggersRouter } from "./modules/triggers/triggers.routes.js";

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.use(helmet());
  app.use(express.json({ limit: JSON_BODY_LIMIT }));

  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  const v1 = express.Router();
  v1.use("/nonces", noncesRouter);
  v1.use("/agents", agentsRouter);
  v1.use("/triggers", triggersRouter);
  app.use(API_PREFIX, v1);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
