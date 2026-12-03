/** Static, non-secret values. Env-driven settings live in config.ts. */

export const API_PREFIX = "/v1";
export const JSON_BODY_LIMIT = "50kb";

// Auth (EIP-712)
export const NONCE_MAX_AGE_MS = 5 * 60_000;
export const SIGNATURE_MAX_AGE_MS = 5 * 60_000;
export const EIP712_DOMAIN_NAME = "AgentProtocol";
export const EIP712_DOMAIN_VERSION = "1";

export const AUTH_HEADERS = {
  address: "x-user-address",
  nonce: "x-nonce",
  timestamp: "x-timestamp",
  signature: "x-signature",
} as const;

export const SIGNED_ACTIONS = {
  agentCreate: "agent:create",
  agentDelete: "agent:delete",
  triggerCreate: "trigger:create",
  triggerUpdate: "trigger:update",
  triggerDelete: "trigger:delete",
  commandCreate: "command:create",
  faucetDrip: "faucet:drip",
} as const;
export type SignedAction = (typeof SIGNED_ACTIONS)[keyof typeof SIGNED_ACTIONS];

// Hyperliquid
export const HYPERLIQUID_NETWORKS = {
  Mainnet: {
    apiUrl: "https://api.hyperliquid.xyz",
    evmRpcUrl: "https://rpc.hyperliquid.xyz/evm",
    evmChainId: 999,
  },
  Testnet: {
    apiUrl: "https://api.hyperliquid-testnet.xyz",
    evmRpcUrl: "https://rpc.hyperliquid-testnet.xyz/evm",
    evmChainId: 998,
  },
} as const;
export const HYPERLIQUID_REQUEST_TIMEOUT_MS = 10_000;
export const HYPERLIQUID_META_TTL_MS = 60_000;

// Agents
export const AGENT_NAME_PREFIX = "ap-";
export const AGENT_NAME_ID_CHARS = 8;

// Triggers
export const DEFAULT_MAX_ACTIVE_TRIGGERS_PER_USER = 50;
export const TRIGGER_LIMITS = {
  maxLeverage: 100,
  maxSlippageBps: 1_000,
  defaultSlippageBps: 100,
  maxPct: 10_000,
  moveBps: { min: 1, max: 10_000 },
  moveWindowMs: { min: 100, max: 3_600_000 },
} as const;
export const DECIMAL_STRING_PATTERN = /^\d{1,20}(\.\d{1,12})?$/;

// Commands (immediate agent actions: open / close / cancel / transfer)
export const COMMAND_LIMITS = {
  /** Commands per Account that may be pending or running at once. */
  maxInFlightPerAccount: 5,
  maxSlippageBps: 1_000,
  defaultSlippageBps: 100,
  listDefaultLimit: 50,
  listMaxLimit: 200,
} as const;

// Faucet
export const FAUCET_DEFAULT_AMOUNT = "0.1";
export const FAUCET_DEFAULT_COOLDOWN_MS = 60 * 60_000;
