# api-protocol

Express API for managing Hyperliquid agent wallets and trade triggers. It only
validates and stores data; a separate backend executes triggers.

Static values (limits, TTLs, header names, Hyperliquid networks) live in `src/constants.ts`;
env-driven settings in `src/config.ts`.

Stack: Express 5, Drizzle + Postgres, Zod, viem (EIP-712 + HyperEVM reads), libsodium.

## Accounts
Everything runs against a protocol **Account** (the contract from `AccountFactory.createAccount`), not the
owner's wallet. The Account is the Hyperliquid account: its balances, positions and orders live under its address,
and the agent is approved for it via `Account.enableTradingOnHlCore`. The signer (`X-User-Address`) is only the
Account's owner.
- No agent or trigger can be created until the user has created an Account.
- Ownership is checked on-chain against `AccountFactory.accountToUser` on every agent/trigger create and trigger
  update. A non-Account address is a `400`, someone else's Account a `403`.
- Each Account has at most one live agent; a user with several Accounts can run one agent per Account.
- Hyperliquid lookups (`extraAgents`, open positions/orders) use the Account address.

## Setup
Requires Node 20+ and Postgres.
```
docker run -d --name apiproto-pg -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=api_protocol -p 5432:5432 postgres:16
npm install
cp .env.example .env     # then set MASTER_KEY (openssl rand -base64 32) and ACCOUNT_FACTORY_ADDRESS
npm run db:migrate
npm run dev              # http://localhost:3000/health
```
Browsers: set `CORS_ORIGINS` (comma-separated origins, e.g. `https://app.example.com`) to let a frontend on another
origin call the API. The auth headers are non-simple, so every signed request is preceded by an `OPTIONS` preflight, which
this handles; without the variable no CORS headers are sent (fine behind a same-origin proxy such as Vite's dev proxy).
Faucet: set `MOCK_BTC_ADDRESS` and `FAUCET_PRIVATE_KEY` (must own the MockBTC contract and hold HYPE for gas;
optional `FAUCET_AMOUNT`, default `0.1`, and `FAUCET_COOLDOWN_MS`, default 1 h); otherwise `/v1/faucet` answers `503`.

Env: `ACCOUNT_FACTORY_ADDRESS` (required; the deployed `AccountFactory` on the HyperEVM chain of `HL_NETWORK`) and
optional `HYPEREVM_RPC_URL` (defaults to the public RPC of `HL_NETWORK`).

```
# e2e tests need a migrated database (they use random users; safe to re-run)
TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/api_protocol npm test
```
Without `TEST_DATABASE_URL`, only the crypto/canonicalisation unit tests run. Migration `0001` deletes any agents and
triggers created before Accounts existed (they were bound to a wallet and can't be used).

## Auth (EIP-712)
Mutating routes need headers `X-User-Address`, `X-Nonce` (from
`GET /v1/nonces/:userAddress`, single use, 5 min), `X-Timestamp` (unix ms),
`X-Signature` over typed data (domain `{name:"AgentProtocol", version:"1"}`; **no `chainId`**, so wallets can sign while
connected to HyperEVM instead of switching networks. Replay protection is the single-use server nonce, the timestamp, the
action and the payload hash):

```
SignedRequest(string action, string resource, bytes32 payloadHash, string nonce, uint256 timestamp)
```
`payloadHash = keccak256(canonicalJson(body))` (keys sorted recursively, `{}` when no
body); `resource` is the `:id` for update/delete routes, else `""`.

## Endpoints (`/v1`)
| Method | Path | Action | Notes |
|---|---|---|---|
| GET | `/nonces/:userAddress` | – | |
| POST | `/agents` | `agent:create` | body `{ accountAddress }`: an Account the signer owns. Generates a keypair (encrypted at rest); returns `agentAddress` and `name`, which the owner approves for the Account with `Account.enableTradingOnHlCore`. `409` if the Account already has a live agent |
| DELETE | `/agents/:id` | `agent:delete` | destroys the stored key and cancels the agent's triggers. Removing it on Hyperliquid is the client's job. `409` while the Account has open positions or resting orders (incl. TP/SL), or a trigger is mid-execution; `502` if Hyperliquid can't be queried |
| GET | `/agents?accountAddress=` | – | the Account's active agent plus `approved` (live Hyperliquid `extraAgents` check for the Account); 404 if none |
| POST | `/triggers` | `trigger:create` | body includes `accountAddress`. Needs an Account the signer owns with an active agent approved on Hyperliquid (else `403`/`409`); same for update. Delete is never blocked. A `price` condition that is already reached at the current Hyperliquid mid price is rejected with `400` (it would fire immediately); `details` carries `currentPrice` |
| PATCH | `/triggers/:id` | `trigger:update` | partial; `condition` replaced wholesale; the Account can't be changed |
| DELETE | `/triggers/:id` | `trigger:delete` | soft delete → `cancelled` |
| POST | `/commands` | `command:create` | body is a union on `type`, always with `accountAddress`: `open_position {asset,isLong,sizeUsdc,leverage,marginMode?,maxSlippageBps?,takeProfitPct?,stopLossPct?}` (market entry now; `sizeUsdc` is notional), `close_position {asset,percent?=100,maxSlippageBps?,cancelOrders?=true}`, `cancel_orders {asset?}`, `transfer {direction: spot_to_perp\|perp_to_spot, amountUsdc}` (always the Account's own balances; no destination field exists). Needs an owned Account with an approved agent (`403`/`409`). `409` when there's no position to close / no order to cancel, or 5 commands are already in flight. Returns `202` with a `pending` command: the backend executes it with the agent and writes the outcome |
| GET | `/commands`, `/commands/:id` | – | list takes `userAddress`, optional `accountAddress`, `status`, `limit`. Poll `status` (`pending → running → done\|failed`), then read `result` / `error` |
| GET | `/accounts?ownerAddress=` | – | the owner's Accounts, read from the Ponder indexer (`idx-protocol`, `INDEXER_URL`) and re-verified against `AccountFactory.accountToUser`, so a lagging index never lists an Account the user no longer owns. `verified:false` if HyperEVM was unreachable; `502` if the indexer is; `503` if `INDEXER_URL` isn't set. The index trails the chain by seconds, so a client that just created an Account should remember it |
| POST | `/faucet` | `faucet:drip` | mints the test token to the signer (body `{}` or `{address}` = the signer). `429` with `details.nextEligibleAt` inside the cooldown, `503` if not configured. Returns once submitted: `{ txHash, amount, nextEligibleAt }` |
| GET | `/triggers`, `/triggers/:id` | – | list takes `userAddress`, optional `accountAddress` and `status` |

Trigger conditions:
```
{ "type": "price", "triggerPrice": "95000", "direction": "above" | "below" }
{ "type": "price_move", "moveBps": 10, "windowMs": 1000, "direction": "up" | "down" }
```

`sizeUsdc` is the **notional** position size in USDC (not margin); margin required = `sizeUsdc / leverage`.
On update, the price check re-runs only when `condition` or `asset` changes.

## Commands vs triggers
A **trigger** is "do this when the price condition is met"; a **command** is "do this now". Both are rows the API validates
and stores and the backend executes with the Account's agent. A command's lifecycle is `pending → running → done | failed`;
`failed.error` is a user-facing sentence, `done.result.summary` says what happened (fills, cancelled orders, amounts).
A pending command the backend doesn't pick up within 5 minutes is failed instead of being executed late.

## Contract with the execution backend
- `agents.hl_account_address` / `triggers.hl_account_address` is the Account: trade, read balances and
  positions, and check approval for **that** address. `user_address` is only the owner.
- `commands` (`pending` rows, `NOTIFY commands_created`): claim `pending → running`, execute with the Account's agent, write
  `done` / `failed`. Accounts aren't stored here: `idx-protocol` (Ponder, its own schema/database) indexes them.
- Watch `triggers` where `status = 'active'`; own transitions to
  `executing` / `executed` / `failed` / `expired`. The API edits/cancels only
  `active` rows, guarded by `version`.
- Agent keys: `agents.encrypted_*` columns, decrypt with `decryptSecret`
  (`src/lib/crypto.ts`) and the same `MASTER_KEY`. Use only `status = 'active'`.
