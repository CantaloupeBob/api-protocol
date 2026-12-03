import { defineConfig } from "vitest/config";

// e2e tests run only when TEST_DATABASE_URL points at a migrated Postgres.
// DATABASE_URL gets a placeholder otherwise (postgres-js connects lazily).
export default defineConfig({
  test: {
    env: {
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? "postgres://unused/unused",
      MASTER_KEY: "dGVzdC1tYXN0ZXIta2V5LTMyLWJ5dGVzLWxvbmchISE=",
      HL_NETWORK: "Testnet",
    },
  },
});
