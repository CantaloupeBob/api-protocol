# api-protocol

Express API for managing Hyperliquid agent wallets and trade triggers. It only
validates and stores data; a separate backend executes triggers.

Static values (limits, TTLs, header names, Hyperliquid networks) live in `src/constants.ts`;
env-driven settings in `src/config.ts`.

Stack: Express 5, Drizzle + Postgres, Zod, viem (EIP-712), libsodium.

## Setup
Requires Node 20+ and Postgres.
```
docker run -d --name apiproto-pg -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=api_protocol -p 5432:5432 postgres:16
npm install
cp .env.example .env     # then set MASTER_KEY: openssl rand -base64 32
npm run db:migrate
npm run dev              # http://localhost:3000/health

# e2e tests need a migrated database (they use random users; safe to re-run)
TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/api_protocol npm test
```
Without `TEST_DATABASE_URL`, only the crypto/canonicalisation unit tests run.

## Auth (EIP-712)
Mutating routes need headers `X-User-Address`, `X-Nonce` (from
`GET /v1/nonces/:userAddress`, single use, 5 min), `X-Timestamp` (unix ms),
`X-Signature` over typed data (domain `{name:"AgentProtocol", version:"1", chainId}`):

```
SignedRequest(string action, string resource, bytes32 payloadHash, string nonce, uint256 timestamp)
```
`payloadHash = keccak256(canonicalJson(body))` (keys sorted recursively, `{}` when no
body); `resource` is the `:id` for update/delete routes, else `""`.

## Endpoints (`/v1`)
| Method | Path | Action | Notes |
|---|---|---|---|
| GET | `/nonces/:userAddress` | – | |
| POST | `/agents` | `agent:create` | generates a keypair (encrypted at rest); returns the agent's `agentAddress` and `name`. The client registers these with Hyperliquid itself |
| DELETE | `/agents/:id` | `agent:delete` | destroys the stored key and cancels the agent's triggers. Removing it on Hyperliquid is the client's job |
| GET | `/agents?userAddress=` | – | the user's active agent plus `approved` (live Hyperliquid `extraAgents` check); 404 if none |
| POST | `/triggers` | `trigger:create` | needs an active agent that is approved on Hyperliquid (else `409`); same for update. Delete is never blocked |
| PATCH | `/triggers/:id` | `trigger:update` | partial; `condition` replaced wholesale |
| DELETE | `/triggers/:id` | `trigger:delete` | soft delete → `cancelled` |
| GET | `/triggers`, `/triggers/:id` | – | |

Trigger conditions:
```
{ "type": "price", "triggerPrice": "95000", "direction": "above" | "below" }
{ "type": "price_move", "moveBps": 10, "windowMs": 1000, "direction": "up" | "down" }
```

## Contract with the execution backend
- Watch `triggers` where `status = 'active'`; own transitions to
  `executing` / `executed` / `failed` / `expired`. The API edits/cancels only
  `active` rows, guarded by `version`.
- Agent keys: `agents.encrypted_*` columns, decrypt with `decryptSecret`
  (`src/lib/crypto.ts`) and the same `MASTER_KEY`. Use only `status = 'active'`.
