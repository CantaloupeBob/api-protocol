import { defineConfig } from "vitest/config";

// e2e tests run only when TEST_DATABASE_URL points at a migrated Postgres.
// DATABASE_URL gets a placeholder otherwise (postgres-js connects lazily).
export default defineConfig({
  test: {
    env: {
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? "postgres://unused/unused",
      MASTER_KEY: "dGVzdC1tYXN0ZXIta2V5LTMyLWJ5dGVzLWxvbmchISE=",
      HL_NETWORK: "Testnet",
      ACCOUNT_FACTORY_ADDRESS: "0x00000000000000000000000000000000000fAc70",
      CORS_ORIGINS: "http://app.test",
      INDEXER_URL: "http://indexer.test:42069",
      MOCK_BTC_ADDRESS: "0x00000000000000000000000000000000000b7C01",
      // throwaway key, funds nothing
      FAUCET_PRIVATE_KEY: "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
      FAUCET_AMOUNT: "0.1",
      FAUCET_COOLDOWN_MS: "3600000",
    },
  },
});
