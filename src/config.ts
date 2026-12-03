import "dotenv/config";
import { z } from "zod";
import {
  DEFAULT_MAX_ACTIVE_TRIGGERS_PER_USER,
  HYPERLIQUID_NETWORKS,
} from "./constants.js";

const EnvSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().min(1),
  MASTER_KEY: z.string().min(1),
  HL_NETWORK: z.enum(["Mainnet", "Testnet"]).default("Testnet"),
  MAX_ACTIVE_TRIGGERS_PER_USER: z.coerce.number().int().positive().default(DEFAULT_MAX_ACTIVE_TRIGGERS_PER_USER),
});

const env = EnvSchema.parse(process.env);

export const config = {
  port: env.PORT,
  databaseUrl: env.DATABASE_URL,
  masterKey: env.MASTER_KEY,
  maxActiveTriggersPerUser: env.MAX_ACTIVE_TRIGGERS_PER_USER,
  hyperliquid: { network: env.HL_NETWORK, ...HYPERLIQUID_NETWORKS[env.HL_NETWORK] },
} as const;
