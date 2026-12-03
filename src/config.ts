import "dotenv/config";
import { getAddress, isAddress } from "viem";
import { z } from "zod";
import {
  DEFAULT_MAX_ACTIVE_TRIGGERS_PER_USER,
  FAUCET_DEFAULT_AMOUNT,
  FAUCET_DEFAULT_COOLDOWN_MS,
  HYPERLIQUID_NETWORKS,
} from "./constants.js";

const EnvSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().min(1),
  MASTER_KEY: z.string().min(1),
  HL_NETWORK: z.enum(["Mainnet", "Testnet"]).default("Testnet"),
  // AccountFactory on the HyperEVM chain of HL_NETWORK; the source of truth for who owns an Account.
  ACCOUNT_FACTORY_ADDRESS: z
    .string()
    .refine(isAddress, "Must be an Ethereum address")
    .transform((v) => getAddress(v)),
  HYPEREVM_RPC_URL: z.url().optional(),
  // Comma-separated browser origins allowed to call the API (e.g. https://app.example.com). Empty = no CORS headers.
  CORS_ORIGINS: z
    .string()
    .default("")
    .transform((v) =>
      v
        .split(",")
        .map((o) => o.trim().replace(/\/$/, ""))
        .filter(Boolean),
    ),
  // Base URL of the Ponder indexer (idx-protocol) that serves each owner's Accounts over GraphQL at /graphql.
  INDEXER_URL: z.url().optional(),
  // Test-token faucet. Disabled unless both are set. The key must own the MockBTC contract (mint is onlyOwner).
  MOCK_BTC_ADDRESS: z
    .string()
    .refine(isAddress, "Must be an Ethereum address")
    .transform((v) => getAddress(v))
    .optional(),
  FAUCET_PRIVATE_KEY: z
    .string()
    .regex(/^0x[0-9a-fA-F]{64}$/, "Must be a 0x-prefixed 32-byte hex key")
    .optional(),
  FAUCET_AMOUNT: z.string().regex(/^\d+(\.\d{1,8})?$/).default(FAUCET_DEFAULT_AMOUNT),
  FAUCET_COOLDOWN_MS: z.coerce.number().int().nonnegative().default(FAUCET_DEFAULT_COOLDOWN_MS),
  MAX_ACTIVE_TRIGGERS_PER_USER: z.coerce.number().int().positive().default(DEFAULT_MAX_ACTIVE_TRIGGERS_PER_USER),
});

const env = EnvSchema.parse(process.env);
const network = HYPERLIQUID_NETWORKS[env.HL_NETWORK];

export const config = {
  port: env.PORT,
  databaseUrl: env.DATABASE_URL,
  masterKey: env.MASTER_KEY,
  maxActiveTriggersPerUser: env.MAX_ACTIVE_TRIGGERS_PER_USER,
  corsOrigins: env.CORS_ORIGINS,
  indexerUrl: env.INDEXER_URL?.replace(/\/$/, ""),
  faucet:
    env.MOCK_BTC_ADDRESS && env.FAUCET_PRIVATE_KEY
      ? {
          tokenAddress: env.MOCK_BTC_ADDRESS,
          privateKey: env.FAUCET_PRIVATE_KEY as `0x${string}`,
          amount: env.FAUCET_AMOUNT,
          cooldownMs: env.FAUCET_COOLDOWN_MS,
        }
      : null,
  accountFactoryAddress: env.ACCOUNT_FACTORY_ADDRESS,
  hyperevm: { rpcUrl: env.HYPEREVM_RPC_URL ?? network.evmRpcUrl, chainId: network.evmChainId },
  hyperliquid: { network: env.HL_NETWORK, ...network },
} as const;
