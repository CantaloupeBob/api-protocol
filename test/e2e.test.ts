import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  decodeFunctionData,
  encodeAbiParameters,
  keccak256,
  parseAbi,
  parseTransaction,
  zeroAddress,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { fetchNonce, signHeaders, signedFetch } from "./helpers.js";

// Needs a migrated Postgres at TEST_DATABASE_URL (see vitest.config.ts); skipped otherwise.
const run = process.env.TEST_DATABASE_URL ? describe : describe.skip;

const factoryAbi = parseAbi(["function accountToUser(address account) view returns (address)"]);
const tokenAbi = parseAbi(["function mint(address to, uint256 amount)"]);
const FAUCET_TOKEN = "0x00000000000000000000000000000000000b7C01";
const randomAddress = () => privateKeyToAccount(generatePrivateKey()).address;

run("api (real HTTP + Postgres, Hyperliquid + HyperEVM stubbed)", () => {
  let server: Server;
  let base: string;
  let sql: typeof import("../src/db/client.js").sql;
  let decryptSecret: typeof import("../src/lib/crypto.js").decryptSecret;

  // Stubbed HyperEVM: AccountFactory.accountToUser(account) -> owner.
  const accountOwners = new Map<string, string>();
  // Stubbed Hyperliquid (keyed by the *Account* address, which is the HL user): market metadata,
  // mid prices, approved agents, and open positions / resting orders.
  const hlApproved = new Map<string, Set<string>>();
  const hlMids: Record<string, string> = { BTC: "100000" };
  const hlExposure = new Map<string, { positions: string[]; orders: number }>();
  // Stubbed faucet chain: raw transactions the API submitted, and a switch to make submission fail.
  const sentRawTxs: string[] = [];
  let rpcRejectsSend = false;
  // Stubbed Ponder indexer (idx-protocol): what its GraphQL would return per owner, and a switch to take it down.
  const indexed = new Map<string, { address: string; owner: string; createdAtBlock: string | null; createdAtTimestamp: string | null; createdTxHash: string | null }[]>();
  let indexerDown = false;
  let lastIndexerQuery: { query: string; variables: { owner: string } } | undefined;
  let rpcUnreachable = false;
  const realFetch = globalThis.fetch;

  beforeAll(async () => {
    const { createApp } = await import("../src/app.js");
    const crypto = await import("../src/lib/crypto.js");
    ({ sql } = await import("../src/db/client.js"));
    decryptSecret = crypto.decryptSecret;
    await crypto.initCrypto(process.env.MASTER_KEY!);

    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (String(url).startsWith("http://indexer.test")) {
        if (indexerDown) throw new TypeError("indexer down");
        expect(String(url)).toBe("http://indexer.test:42069/graphql");
        lastIndexerQuery = JSON.parse(init!.body as string);
        const items = indexed.get(lastIndexerQuery!.variables.owner) ?? [];
        return Response.json({ data: { accounts: { items } } });
      }
      if (!String(url).includes("hyperliquid")) return realFetch(url, init);
      const req = JSON.parse(init!.body as string);

      if (req.method?.startsWith("eth_") && rpcUnreachable) throw new TypeError("rpc down");
      if (req.method === "eth_call" && req.params[0].to.toLowerCase() === FAUCET_TOKEN.toLowerCase()) {
        // decimals()
        return Response.json({ jsonrpc: "2.0", id: req.id, result: encodeAbiParameters([{ type: "uint8" }], [8]) });
      }
      if (req.method === "eth_chainId") return Response.json({ jsonrpc: "2.0", id: req.id, result: "0x3e6" });
      if (req.method === "eth_getTransactionCount") return Response.json({ jsonrpc: "2.0", id: req.id, result: "0x0" });
      if (req.method === "eth_estimateGas") return Response.json({ jsonrpc: "2.0", id: req.id, result: "0x30d40" });
      if (req.method === "eth_gasPrice" || req.method === "eth_maxPriorityFeePerGas") {
        return Response.json({ jsonrpc: "2.0", id: req.id, result: "0x3b9aca00" });
      }
      if (req.method === "eth_getBlockByNumber") {
        return Response.json({
          jsonrpc: "2.0", id: req.id,
          result: {
            number: "0x1", hash: "0x" + "11".repeat(32), parentHash: "0x" + "22".repeat(32), timestamp: "0x1",
            baseFeePerGas: "0x3b9aca00", gasLimit: "0x1c9c380", gasUsed: "0x0", transactions: [], miner: zeroAddress,
          },
        });
      }
      if (req.method === "eth_sendRawTransaction") {
        if (rpcRejectsSend) {
          return Response.json({ jsonrpc: "2.0", id: req.id, error: { code: -32000, message: "insufficient funds" } });
        }
        sentRawTxs.push(req.params[0]);
        return Response.json({ jsonrpc: "2.0", id: req.id, result: keccak256(req.params[0]) });
      }
      if (req.method === "eth_call") {
        const { args } = decodeFunctionData({ abi: factoryAbi, data: req.params[0].data });
        const owner = accountOwners.get((args![0] as string).toLowerCase()) ?? zeroAddress;
        return Response.json({
          jsonrpc: "2.0",
          id: req.id,
          result: encodeAbiParameters([{ type: "address" }], [owner as `0x${string}`]),
        });
      }

      if (req.type === "meta") {
        return Response.json({ universe: [{ name: "BTC", maxLeverage: 40 }] });
      }
      if (req.type === "allMids") return Response.json(hlMids);
      if (req.type === "clearinghouseState") {
        const { positions = [] } = hlExposure.get(req.user.toLowerCase()) ?? {};
        return Response.json({
          assetPositions: positions.map((coin) => ({ position: { coin, szi: "0.5" } })),
        });
      }
      if (req.type === "frontendOpenOrders") {
        const { orders = 0 } = hlExposure.get(req.user.toLowerCase()) ?? {};
        return Response.json(Array.from({ length: orders }, () => ({ coin: "BTC" })));
      }
      const agents = [...(hlApproved.get(req.user.toLowerCase()) ?? [])];
      return Response.json(
        agents.map((address) => ({ name: "x", address, validUntil: Date.now() + 60_000 })),
      );
    });
    server = createApp().listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server.close();
    await sql.end();
    vi.unstubAllGlobals();
  });

  /** A signer plus a protocol Account it owns (`hl`, the Hyperliquid account). */
  type User = ReturnType<typeof newUser>;
  const newUser = () => {
    const signer = privateKeyToAccount(generatePrivateKey());
    const hl = randomAddress();
    accountOwners.set(hl.toLowerCase(), signer.address);
    return Object.assign(signer, { hl });
  };
  const setApproved = (account: string, agentAddress: string, approved: boolean) => {
    const set = hlApproved.get(account.toLowerCase()) ?? new Set<string>();
    approved ? set.add(agentAddress.toLowerCase()) : set.delete(agentAddress.toLowerCase());
    hlApproved.set(account.toLowerCase(), set);
  };
  const countTriggers = async (address: string) => {
    const [row] = await sql`select count(*)::int as n from triggers where user_address = ${address}`;
    return row!.n as number;
  };

  const createAgent = (u: User, body: unknown = { accountAddress: u.hl }) =>
    signedFetch(base, u, { method: "POST", path: "/v1/agents", action: "agent:create", body });
  const getAgent = (account: string) => fetch(`${base}/v1/agents?accountAddress=${account}`);
  /** Creates an agent for the user's Account and marks it approved on (stubbed) Hyperliquid. */
  const setupApprovedAgent = async (u: User) => {
    const { agent } = await (await createAgent(u)).json();
    setApproved(u.hl, agent.agentAddress, true);
    return agent;
  };

  const triggerBody = {
    asset: "BTC", isLong: true, sizeUsdc: "100", leverage: 5,
    condition: { type: "price_move", moveBps: 10, windowMs: 1000, direction: "down" },
  };
  /** `body` overrides fields of the default trigger, which targets the user's own Account. */
  const createTrigger = (u: User, body: object = {}) =>
    signedFetch(base, u, {
      method: "POST", path: "/v1/triggers", action: "trigger:create",
      body: { ...triggerBody, accountAddress: u.hl, ...body },
    });

  describe("authentication", () => {
    it("rejects requests without credentials", async () => {
      expect((await fetch(`${base}/v1/agents`, { method: "POST" })).status).toBe(401);
    });

    it("rejects a body that differs from what was signed", async () => {
      const u = newUser();
      const res = await signedFetch(
        base, u,
        { method: "POST", path: "/v1/agents", action: "agent:create", body: { accountAddress: u.hl } },
        { accountAddress: u.hl, sneaky: true },
      );
      expect(res.status).toBe(401);
    });

    it("rejects a signature bound to a different resource id", async () => {
      const res = await signedFetch(base, newUser(), {
        method: "DELETE", path: `/v1/triggers/${crypto.randomUUID()}`,
        action: "trigger:delete", resource: "another-id",
      });
      expect(res.status).toBe(401);
    });

    it("rejects an expired timestamp", async () => {
      const u = newUser();
      const res = await signedFetch(base, u, {
        method: "POST", path: "/v1/agents", action: "agent:create", body: { accountAddress: u.hl },
        timestamp: Date.now() - 10 * 60_000,
      });
      expect(res.status).toBe(401);
    });

    it("rejects replay of a captured request (nonce is single-use)", async () => {
      const u = newUser();
      const call = {
        method: "POST", path: "/v1/agents", action: "agent:create", body: { accountAddress: u.hl },
      } as const;
      const headers = await signHeaders(base, u, call, await fetchNonce(base, u.address));
      const send = () =>
        fetch(`${base}/v1/agents`, { method: "POST", headers, body: JSON.stringify(call.body) });

      expect((await send()).status).toBe(201);
      expect((await send()).status).toBe(401);
    });

    it("rejects a nonce issued to another user", async () => {
      const [a, b] = [newUser(), newUser()];
      const call = {
        method: "POST", path: "/v1/agents", action: "agent:create", body: { accountAddress: b.hl },
      } as const;
      const headers = await signHeaders(base, b, call, await fetchNonce(base, a.address));
      expect(
        (await fetch(`${base}/v1/agents`, { method: "POST", headers, body: JSON.stringify(call.body) })).status,
      ).toBe(401);
    });
  });

  describe("accounts", () => {
    it("no agent can be created without an Account the signer owns", async () => {
      const u = newUser();

      // missing / malformed
      expect((await createAgent(u, {})).status).toBe(400);
      expect((await createAgent(u, { accountAddress: "nope" })).status).toBe(400);

      // not an Account created by the protocol
      const stranger = randomAddress();
      const noAccount = await createAgent(u, { accountAddress: stranger });
      expect(noAccount.status).toBe(400);
      expect((await noAccount.json()).error.message).toMatch(/not an Account created by the protocol/);

      // someone else's Account
      const other = newUser();
      expect((await createAgent(u, { accountAddress: other.hl })).status).toBe(403);

      const [row] = await sql`select count(*)::int as n from agents where user_address = ${u.address}`;
      expect(row!.n).toBe(0);
    });

    it("trading is refused once the Account changes hands", async () => {
      const [seller, buyer] = [newUser(), newUser()];
      await setupApprovedAgent(seller);
      expect((await createTrigger(seller)).status).toBe(201);

      accountOwners.set(seller.hl.toLowerCase(), buyer.address);
      expect((await createTrigger(seller)).status).toBe(403);
      // ...and the new owner can't use the previous owner's agent either
      const res = await createTrigger(buyer, { accountAddress: seller.hl });
      expect(res.status).toBe(409);
      expect((await res.json()).error.message).toMatch(/no active agent of yours/);
    });
  });

  describe("agents", () => {
    it("creates an agent for the Account whose stored key the backend can decrypt, and exposes no secrets", async () => {
      const u = newUser();
      const res = await createAgent(u);
      expect(res.status).toBe(201);
      const raw = await res.text();
      expect(raw).not.toMatch(/encrypted|privateKey|dek/i);

      const { agent } = JSON.parse(raw);
      expect(agent).toMatchObject({ userAddress: u.address, accountAddress: u.hl, status: "active" });
      expect(agent.name).toMatch(/^ap-/);

      const [row] = await sql`select * from agents where id = ${agent.id}`;
      expect(row!.hl_account_address).toBe(u.hl);
      const key = decryptSecret({
        encryptedValue: row!.encrypted_private_key,
        valueNonce: row!.private_key_nonce,
        encryptedDek: row!.encrypted_dek,
        dekNonce: row!.dek_nonce,
      });
      expect(privateKeyToAccount(key as `0x${string}`).address).toBe(agent.agentAddress);
    });

    it("GET returns the Account's agent with its live Hyperliquid approval state; 404 when none", async () => {
      const u = newUser();
      expect((await getAgent(u.hl)).status).toBe(404);

      const { agent } = await (await createAgent(u)).json();
      expect((await (await getAgent(u.hl)).json()).agent).toEqual({ ...agent, approved: false });

      // approval is looked up for the Account, not for the owner's wallet
      setApproved(u.address, agent.agentAddress, true);
      expect((await (await getAgent(u.hl)).json()).agent.approved).toBe(false);
      setApproved(u.hl, agent.agentAddress, true);
      expect((await (await getAgent(u.hl)).json()).agent.approved).toBe(true);
    });

    it("allows one live agent per Account, so one user can run an agent on each of their Accounts", async () => {
      const u = newUser();
      expect((await createAgent(u)).status).toBe(201);
      expect((await createAgent(u)).status).toBe(409);

      const second = randomAddress();
      accountOwners.set(second.toLowerCase(), u.address);
      expect((await createAgent(u, { accountAddress: second })).status).toBe(201);
    });

    it("delete destroys the key, cancels the agent's triggers, and frees the Account for a new agent", async () => {
      const u = newUser();
      const agent = await setupApprovedAgent(u);
      const { trigger } = await (await createTrigger(u)).json();
      const del = (user: User) =>
        signedFetch(base, user, {
          method: "DELETE", path: `/v1/agents/${agent.id}`,
          action: "agent:delete", resource: agent.id,
        });

      expect((await del(newUser())).status).toBe(403);
      const res = await del(u);
      expect(res.status).toBe(200);
      expect((await res.json()).agent.status).toBe("revoked");
      expect((await del(u)).status).toBe(409);

      const [row] = await sql`select encrypted_private_key, encrypted_dek from agents where id = ${agent.id}`;
      expect(row).toEqual({ encrypted_private_key: null, encrypted_dek: null });
      expect((await (await fetch(`${base}/v1/triggers/${trigger.id}`)).json()).trigger.status).toBe("cancelled");
      expect((await getAgent(u.hl)).status).toBe(404);
      expect((await createAgent(u)).status).toBe(201);
    });

    it("refuses to delete the agent while the Account has open positions or orders", async () => {
      const u = newUser();
      const agent = await setupApprovedAgent(u);
      const { trigger } = await (await createTrigger(u)).json();
      const del = () =>
        signedFetch(base, u, {
          method: "DELETE", path: `/v1/agents/${agent.id}`,
          action: "agent:delete", resource: agent.id,
        });

      // Exposure on the owner's wallet is irrelevant; only the Account's counts.
      hlExposure.set(u.address.toLowerCase(), { positions: ["BTC"], orders: 3 });

      hlExposure.set(u.hl.toLowerCase(), { positions: ["BTC"], orders: 2 });
      const refused = await del();
      expect(refused.status).toBe(409);
      expect((await refused.json()).error.message).toMatch(
        new RegExp(`Account ${u.hl} has open positions \\(BTC\\) and 2 open orders`),
      );

      hlExposure.set(u.hl.toLowerCase(), { positions: [], orders: 1 });
      const ordersOnly = await del();
      expect(ordersOnly.status).toBe(409);
      expect((await ordersOnly.json()).error.message).toMatch(/1 open order\./);

      // Nothing was touched by the refusals.
      expect((await getAgent(u.hl)).status).toBe(200);
      expect((await (await fetch(`${base}/v1/triggers/${trigger.id}`)).json()).trigger.status).toBe("active");

      hlExposure.delete(u.hl.toLowerCase());
      expect((await del()).status).toBe(200);
    });

    it("refuses to delete the agent while one of its triggers is executing", async () => {
      const u = newUser();
      const agent = await setupApprovedAgent(u);
      const { trigger } = await (await createTrigger(u)).json();
      await sql`update triggers set status = 'executing' where id = ${trigger.id}`;
      const res = await signedFetch(base, u, {
        method: "DELETE", path: `/v1/agents/${agent.id}`,
        action: "agent:delete", resource: agent.id,
      });
      expect(res.status).toBe(409);
      expect((await res.json()).error.message).toMatch(/being executed/);
    });
  });

  describe("triggers", () => {
    it("requires an Account with an active agent that is approved on Hyperliquid", async () => {
      const u = newUser();
      expect((await createTrigger(u)).status).toBe(409); // no agent

      const { agent } = await (await createAgent(u)).json();
      const notApproved = await createTrigger(u);
      expect(notApproved.status).toBe(409); // not approved
      expect((await notApproved.json()).error.message).toMatch(/enableTradingOnHlCore/);
      expect(await countTriggers(u.address)).toBe(0);

      setApproved(u.hl, agent.agentAddress, true);
      const created = await createTrigger(u);
      expect(created.status).toBe(201);
      const { trigger } = await created.json();
      expect(trigger.accountAddress).toBe(u.hl);
      const [stored] = await sql`select hl_account_address, agent_id from triggers where id = ${trigger.id}`;
      expect(stored).toEqual({ hl_account_address: u.hl, agent_id: agent.id });

      // Approval revoked on Hyperliquid: no new or edited triggers, but cancelling still works.
      setApproved(u.hl, agent.agentAddress, false);
      expect((await createTrigger(u)).status).toBe(409);
      const call = (method: string, body?: unknown) =>
        signedFetch(base, u, {
          method, path: `/v1/triggers/${trigger.id}`, resource: trigger.id, body,
          action: method === "PATCH" ? "trigger:update" : "trigger:delete",
        });
      expect((await call("PATCH", { leverage: 3 })).status).toBe(409);
      expect((await call("DELETE")).status).toBe(200);
    });

    it("cannot target an Account the signer doesn't own, or one that isn't an Account", async () => {
      const [a, b] = [newUser(), newUser()];
      await setupApprovedAgent(b);
      expect((await createTrigger(a, { accountAddress: b.hl })).status).toBe(403);
      expect((await createTrigger(a, { accountAddress: randomAddress() })).status).toBe(400);
      expect((await createTrigger(a, { accountAddress: undefined })).status).toBe(400);
      expect(await countTriggers(a.address)).toBe(0);
    });

    it("lists triggers filtered by Account", async () => {
      const u = newUser();
      await setupApprovedAgent(u);
      await createTrigger(u);
      const list = (qs: string) =>
        fetch(`${base}/v1/triggers?userAddress=${u.address}${qs}`).then((r) => r.json());
      expect((await list("")).triggers).toHaveLength(1);
      expect((await list(`&accountAddress=${u.hl}`)).triggers).toHaveLength(1);
      expect((await list(`&accountAddress=${randomAddress()}`)).triggers).toHaveLength(0);
    });

    it("stores price_move and price conditions in the columns the backend reads", async () => {
      const u = newUser();
      await setupApprovedAgent(u);

      const created = await createTrigger(u);
      expect(created.status).toBe(201);
      const { trigger } = await created.json();
      expect(trigger.condition).toEqual(triggerBody.condition);
      const [a] = await sql`select condition_type, move_bps, move_window_ms, move_direction, trigger_price from triggers where id = ${trigger.id}`;
      expect(a).toEqual({
        condition_type: "price_move", move_bps: 10, move_window_ms: 1000,
        move_direction: "down", trigger_price: null,
      });

      const upd = await signedFetch(base, u, {
        method: "PATCH", path: `/v1/triggers/${trigger.id}`, action: "trigger:update",
        resource: trigger.id,
        body: { condition: { type: "price", triggerPrice: "95000.5", direction: "below" }, leverage: 10 },
      });
      expect(upd.status).toBe(200);
      const [b] = await sql`select condition_type, move_bps, move_window_ms, move_direction, trigger_price, price_direction, leverage, version from triggers where id = ${trigger.id}`;
      expect(b).toMatchObject({
        condition_type: "price", move_bps: null, move_window_ms: null, move_direction: null,
        price_direction: "below", leverage: 10, version: 2,
      });
      expect(Number(b!.trigger_price)).toBe(95000.5);
    });

    it("rejects invalid input", async () => {
      const u = newUser();
      await setupApprovedAgent(u);
      const cases: [string, object][] = [
        ["leverage above the market cap", { ...triggerBody, leverage: 50 }],
        ["unknown asset", { ...triggerBody, asset: "NOPE" }],
        ["mixed condition fields", { ...triggerBody, condition: { ...triggerBody.condition, triggerPrice: "1" } }],
        ["zero trigger price", { ...triggerBody, condition: { type: "price", triggerPrice: "0", direction: "above" } }],
        ["unknown top-level field", { ...triggerBody, hax: 1 }],
      ];
      for (const [name, body] of cases) {
        expect((await createTrigger(u, body)).status, name).toBe(400);
      }
    });

    it("rejects a price trigger whose level is already reached, with the current price", async () => {
      const u = newUser();
      await setupApprovedAgent(u);
      const price = (triggerPrice: string, direction: "above" | "below") => ({
        ...triggerBody, condition: { type: "price", triggerPrice, direction },
      });

      // mid is 100000
      for (const [name, body] of [
        ["above a level below the price", price("99000", "above")],
        ["above the exact price", price("100000", "above")],
        ["below a level above the price", price("101000", "below")],
        ["below the exact price", price("100000", "below")],
      ] as const) {
        const res = await createTrigger(u, body);
        expect(res.status, name).toBe(400);
        const { error } = await res.json();
        expect(error.message, name).toMatch(/would fire immediately/);
        expect(error.message, name).toMatch(/current BTC price \(100000\)/);
        expect(error.details, name).toMatchObject({ asset: "BTC", currentPrice: 100000 });
      }
      expect(await countTriggers(u.address)).toBe(0);

      expect((await createTrigger(u, price("101000", "above"))).status).toBe(201);
      expect((await createTrigger(u, price("99000", "below"))).status).toBe(201);
    });

    it("re-checks the price on update only when the condition changes", async () => {
      const u = newUser();
      await setupApprovedAgent(u);
      const { trigger } = await (
        await createTrigger(u, {
          ...triggerBody, condition: { type: "price", triggerPrice: "101000", direction: "above" },
        })
      ).json();
      const patch = (body: unknown) =>
        signedFetch(base, u, {
          method: "PATCH", path: `/v1/triggers/${trigger.id}`, action: "trigger:update",
          resource: trigger.id, body,
        });

      expect((await patch({ condition: { type: "price", triggerPrice: "99000", direction: "above" } })).status).toBe(400);

      // The market moves through the level; unrelated edits still work.
      hlMids.BTC = "102000";
      try {
        expect((await patch({ leverage: 3 })).status).toBe(200);
        expect((await patch({ condition: { type: "price", triggerPrice: "103000", direction: "above" } })).status).toBe(200);
      } finally {
        hlMids.BTC = "100000";
      }
    });

    it("only the owner can modify; cancelled triggers can't be edited", async () => {
      const u = newUser();
      await setupApprovedAgent(u);
      const { trigger } = await (await createTrigger(u)).json();
      const call = (user: User, method: string, body?: unknown) =>
        signedFetch(base, user, {
          method, path: `/v1/triggers/${trigger.id}`, resource: trigger.id, body,
          action: method === "PATCH" ? "trigger:update" : "trigger:delete",
        });

      expect((await call(newUser(), "DELETE")).status).toBe(403);
      expect((await call(u, "DELETE")).status).toBe(200);
      expect((await call(u, "PATCH", { leverage: 3 })).status).toBe(409);
      expect((await call(u, "DELETE")).status).toBe(409);
    });

    it("limits active triggers per user", async () => {
      const u = newUser();
      await setupApprovedAgent(u);
      const { config } = await import("../src/config.js");
      for (let i = 0; i < config.maxActiveTriggersPerUser; i++) {
        await sql`insert into triggers (user_address, hl_account_address, agent_id, asset, is_long, size_usdc, leverage, max_slippage_bps, condition_type, trigger_price, price_direction)
          select ${u.address}, ${u.hl}, id, 'BTC', true, 1, 1, 100, 'price', 1, 'above' from agents where user_address = ${u.address}`;
      }
      expect((await createTrigger(u)).status).toBe(409);
    });
  });

  describe("CORS", () => {
    const preflight = (origin: string) =>
      fetch(`${base}/v1/commands`, {
        method: "OPTIONS",
        headers: {
          origin,
          "access-control-request-method": "POST",
          "access-control-request-headers": "content-type,x-user-address,x-nonce,x-timestamp,x-signature",
        },
      });

    it("answers the browser preflight for an allowed origin, including the auth headers", async () => {
      const res = await preflight("http://app.test");
      expect(res.status).toBe(204);
      expect(res.headers.get("access-control-allow-origin")).toBe("http://app.test");
      const allowed = res.headers.get("access-control-allow-headers")!.toLowerCase();
      for (const h of ["x-user-address", "x-nonce", "x-timestamp", "x-signature", "content-type"]) {
        expect(allowed).toContain(h);
      }
    });

    it("gives other origins no CORS headers", async () => {
      expect((await preflight("http://evil.test")).headers.get("access-control-allow-origin")).toBeNull();
    });

    it("lets the browser read normal responses from an allowed origin", async () => {
      const res = await fetch(`${base}/health`, { headers: { origin: "http://app.test" } });
      expect(res.headers.get("access-control-allow-origin")).toBe("http://app.test");
      expect(res.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
    });
  });

  describe("account index (Ponder)", () => {
    const list = async (owner: string) =>
      (await (await fetch(`${base}/v1/accounts?ownerAddress=${owner}`)).json()).accounts as {
        address: string; ownerAddress: string; blockNumber: number | null; createdAt: string | null; verified: boolean;
      }[];
    /** What Ponder stores: lower-case hex, bigints as strings. */
    const index = (owner: string, account: string, extra: object = {}) => {
      const row = {
        address: account.toLowerCase(), owner: owner.toLowerCase(), createdAtBlock: "12",
        createdAtTimestamp: "1790000000", createdTxHash: "0xabc", ...extra,
      };
      indexed.set(owner.toLowerCase(), [...(indexed.get(owner.toLowerCase()) ?? []), row]);
    };

    it("lists the owner's indexed Accounts, checksummed and re-verified on-chain", async () => {
      const u = newUser();
      index(u.address, u.hl);
      const accounts = await list(u.address);
      expect(accounts).toHaveLength(1);
      expect(accounts[0]).toMatchObject({
        address: u.hl, ownerAddress: u.address, blockNumber: 12, verified: true,
        createdAt: new Date(1790000000 * 1000).toISOString(),
      });
      // asks the indexer for exactly this owner, lower-cased (Ponder stores lower-case hex)
      expect(lastIndexerQuery!.variables.owner).toBe(u.address.toLowerCase());
    });

    it("never lists an Account the factory says the user no longer owns, even if the index is behind", async () => {
      const [seller, buyer] = [newUser(), newUser()];
      index(seller.address, seller.hl); // the index hasn't seen the transfer yet
      accountOwners.set(seller.hl.toLowerCase(), buyer.address);
      expect(await list(seller.address)).toHaveLength(0);
    });

    it("drops indexed addresses that aren't Accounts at all", async () => {
      const u = newUser();
      index(u.address, randomAddress());
      expect(await list(u.address)).toHaveLength(0);
    });

    it("handles rows the indexer only partly knows (initialization seen, creation not yet)", async () => {
      const u = newUser();
      index(u.address, u.hl, { createdAtBlock: null, createdAtTimestamp: null, createdTxHash: null });
      expect((await list(u.address))[0]).toMatchObject({ address: u.hl, blockNumber: null, createdAt: null });
    });

    it("returns an empty list for an owner with none", async () => {
      expect(await list(newUser().address)).toEqual([]);
    });

    it("still answers, unverified, when HyperEVM is unreachable", async () => {
      const u = newUser();
      index(u.address, u.hl);
      rpcUnreachable = true;
      try {
        const accounts = await list(u.address);
        expect(accounts).toHaveLength(1);
        expect(accounts[0]!.verified).toBe(false);
      } finally {
        rpcUnreachable = false;
      }
    });

    it("answers 502 when the indexer is down, so clients can fall back", async () => {
      indexerDown = true;
      try {
        expect((await fetch(`${base}/v1/accounts?ownerAddress=${newUser().address}`)).status).toBe(502);
      } finally {
        indexerDown = false;
      }
    });

    it("requires a valid owner address", async () => {
      expect((await fetch(`${base}/v1/accounts?ownerAddress=nope`)).status).toBe(400);
    });
  });

  describe("faucet", () => {
    const drip = (u: User, body: unknown = { address: u.address }) =>
      signedFetch(base, u, { method: "POST", path: "/v1/faucet", action: "faucet:drip", body });

    it("mints the configured amount to the signer, signed by the faucet key", async () => {
      const u = newUser();
      sentRawTxs.length = 0;
      const res = await drip(u);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.amount).toBe("0.1");
      expect(body.txHash).toMatch(/^0x[0-9a-f]{64}$/);
      expect(Date.parse(body.nextEligibleAt)).toBeGreaterThan(Date.now());

      const tx = parseTransaction(sentRawTxs.at(-1) as `0x${string}`);
      expect(tx.to?.toLowerCase()).toBe(FAUCET_TOKEN.toLowerCase());
      const { functionName, args } = decodeFunctionData({ abi: tokenAbi, data: tx.data! });
      expect(functionName).toBe("mint");
      expect(args).toEqual([u.address, 10_000_000n]); // 0.1 at 8 decimals
    });

    it("enforces the per-address cooldown with a 429 and the next eligible time", async () => {
      const u = newUser();
      expect((await drip(u)).status).toBe(200);
      const again = await drip(u);
      expect(again.status).toBe(429);
      const { error } = await again.json();
      expect(error.code).toBe("rate_limited");
      expect(Date.parse(error.details.nextEligibleAt)).toBeGreaterThan(Date.now());
      // other addresses are unaffected
      expect((await drip(newUser())).status).toBe(200);
    });

    it("lets two simultaneous requests through only once", async () => {
      const u = newUser();
      const results = await Promise.all([drip(u), drip(u), drip(u)]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 429, 429]);
    });

    it("only pays the signer", async () => {
      const u = newUser();
      expect((await drip(u, { address: randomAddress() })).status).toBe(403);
      expect((await drip(u, { address: u.address, extra: 1 })).status).toBe(400);
      expect((await signedFetch(base, u, { method: "POST", path: "/v1/faucet", action: "faucet:drip" })).status).toBe(200);
    });

    it("doesn't use up the cooldown when the mint couldn't be sent", async () => {
      const u = newUser();
      rpcRejectsSend = true;
      try {
        expect((await drip(u)).status).toBe(502);
      } finally {
        rpcRejectsSend = false;
      }
      expect((await drip(u)).status).toBe(200);
    });

    it("needs a signature", async () => {
      expect((await fetch(`${base}/v1/faucet`, { method: "POST" })).status).toBe(401);
    });
  });

  describe("commands", () => {
    const command = (u: User, body: object, action: "command:create" | "trigger:create" = "command:create") =>
      signedFetch(base, u, { method: "POST", path: "/v1/commands", action: action as never, body });
    const open = { type: "open_position", asset: "BTC", isLong: true, sizeUsdc: "100", leverage: 5 };
    const stored = async (id: string) => (await sql`select * from commands where id = ${id}`)[0]!;

    it("queues an open_position for the agent with defaults filled in, and never executes it itself", async () => {
      const u = newUser();
      const agent = await setupApprovedAgent(u);
      const res = await command(u, { ...open, accountAddress: u.hl });
      expect(res.status).toBe(202);
      const { command: c } = await res.json();
      expect(c).toMatchObject({
        type: "open_position", status: "pending", accountAddress: u.hl, error: null, result: null,
        params: {
          asset: "BTC", isLong: true, sizeUsdc: "100", leverage: 5, marginMode: "cross",
          maxSlippageBps: 100, takeProfitPct: null, stopLossPct: null,
        },
      });
      const row = await stored(c.id);
      expect(row.user_address).toBe(u.address);
      expect(row.hl_account_address).toBe(u.hl);
      expect(row.agent_id).toBe(agent.id);
      // params hold only the trade, not the routing fields
      expect(row.params).not.toHaveProperty("type");
      expect(row.params).not.toHaveProperty("accountAddress");
    });

    it("requires EIP-712 auth bound to this action and body", async () => {
      const u = newUser();
      await setupApprovedAgent(u);
      const body = { ...open, accountAddress: u.hl };
      expect((await fetch(`${base}/v1/commands`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } })).status).toBe(401);
      // signed for a different action
      expect((await command(u, body, "trigger:create")).status).toBe(401);
      // body changed after signing
      const res = await signedFetch(base, u, { method: "POST", path: "/v1/commands", action: "command:create" as never, body }, { ...body, sizeUsdc: "999999" });
      expect(res.status).toBe(401);
      const [n] = await sql`select count(*)::int as n from commands where user_address = ${u.address}`;
      expect(n!.n).toBe(0);
    });

    it("needs an Account the signer owns with an approved agent", async () => {
      const [u, other] = [newUser(), newUser()];
      // no agent yet
      expect((await command(u, { ...open, accountAddress: u.hl })).status).toBe(409);
      // someone else's Account
      await setupApprovedAgent(other);
      expect((await command(u, { ...open, accountAddress: other.hl })).status).toBe(403);
      // agent exists but isn't approved on Hyperliquid
      await createAgent(u);
      const res = await command(u, { ...open, accountAddress: u.hl });
      expect(res.status).toBe(409);
      expect((await res.json()).error.message).toMatch(/not approved/);
    });

    it("validates the shape strictly", async () => {
      const u = newUser();
      await setupApprovedAgent(u);
      const bad = (extra: object) => command(u, { ...open, accountAddress: u.hl, ...extra });
      expect((await bad({ type: "nope" })).status).toBe(400);
      expect((await bad({ leverage: 0 })).status).toBe(400);
      expect((await bad({ leverage: 500 })).status).toBe(400);
      expect((await bad({ sizeUsdc: 100 })).status).toBe(400);
      expect((await bad({ sizeUsdc: "0" })).status).toBe(400);
      expect((await bad({ maxSlippageBps: 5000 })).status).toBe(400);
      expect((await bad({ surprise: true })).status).toBe(400);
      expect((await bad({ asset: "DOESNOTEXIST" })).status).toBe(400);
      expect((await bad({ leverage: 41 })).status).toBe(400); // asset max is 40x
      const [n] = await sql`select count(*)::int as n from commands where user_address = ${u.address}`;
      expect(n!.n).toBe(0);
    });

    it("close_position needs an open position, and defaults to a full close that also cancels orders", async () => {
      const u = newUser();
      await setupApprovedAgent(u);
      const close = { type: "close_position", accountAddress: u.hl, asset: "BTC" };
      const none = await command(u, close);
      expect(none.status).toBe(409);
      expect((await none.json()).error.message).toMatch(/no open BTC position/);

      hlExposure.set(u.hl.toLowerCase(), { positions: ["BTC"], orders: 0 });
      const res = await command(u, close);
      expect(res.status).toBe(202);
      expect((await res.json()).command.params).toEqual({
        asset: "BTC", percent: 100, maxSlippageBps: 100, cancelOrders: true,
      });
      expect((await command(u, { ...close, percent: 0 })).status).toBe(400);
      expect((await command(u, { ...close, percent: 101 })).status).toBe(400);
      expect((await command(u, { ...close, asset: "ETH" })).status).toBe(409);
    });

    it("cancel_orders needs something to cancel", async () => {
      const u = newUser();
      await setupApprovedAgent(u);
      const cancel = { type: "cancel_orders", accountAddress: u.hl };
      expect((await command(u, cancel)).status).toBe(409);
      hlExposure.set(u.hl.toLowerCase(), { positions: [], orders: 2 });
      const res = await command(u, cancel);
      expect(res.status).toBe(202);
      expect((await res.json()).command.params).toEqual({ asset: null });
      expect((await command(u, { ...cancel, asset: "ETH" })).status).toBe(409);
    });

    it("transfer only moves between the Account's own balances", async () => {
      const u = newUser();
      await setupApprovedAgent(u);
      const res = await command(u, { type: "transfer", accountAddress: u.hl, direction: "spot_to_perp", amountUsdc: "25.5" });
      expect(res.status).toBe(202);
      expect((await res.json()).command.params).toEqual({ direction: "spot_to_perp", amountUsdc: "25.5" });
      // there is deliberately no way to name a destination
      expect((await command(u, { type: "transfer", accountAddress: u.hl, direction: "spot_to_perp", amountUsdc: "1", destination: randomAddress() })).status).toBe(400);
      expect((await command(u, { type: "transfer", accountAddress: u.hl, direction: "sideways", amountUsdc: "1" })).status).toBe(400);
    });

    it("caps commands in flight per Account", async () => {
      const u = newUser();
      await setupApprovedAgent(u);
      const { COMMAND_LIMITS } = await import("../src/constants.js");
      const transfer = { type: "transfer", accountAddress: u.hl, direction: "perp_to_spot", amountUsdc: "1" };
      for (let i = 0; i < COMMAND_LIMITS.maxInFlightPerAccount; i++) {
        expect((await command(u, transfer)).status).toBe(202);
      }
      expect((await command(u, transfer)).status).toBe(409);
      // finished commands don't count
      await sql`update commands set status = 'done' where user_address = ${u.address}`;
      expect((await command(u, transfer)).status).toBe(202);
    });

    it("lists and fetches commands, including the backend's outcome", async () => {
      const u = newUser();
      await setupApprovedAgent(u);
      const { command: c } = await (await command(u, { type: "transfer", accountAddress: u.hl, direction: "spot_to_perp", amountUsdc: "5" })).json();
      await sql`update commands set status = 'failed', error = 'Amount exceeds the available spot balance' where id = ${c.id}`;

      const got = await (await fetch(`${base}/v1/commands/${c.id}`)).json();
      expect(got.command).toMatchObject({ id: c.id, status: "failed", error: "Amount exceeds the available spot balance" });

      const list = await (await fetch(`${base}/v1/commands?userAddress=${u.address}&accountAddress=${u.hl}`)).json();
      expect(list.commands.map((x: { id: string }) => x.id)).toEqual([c.id]);
      const none = await (await fetch(`${base}/v1/commands?userAddress=${u.address}&status=pending`)).json();
      expect(none.commands).toEqual([]);
      expect((await fetch(`${base}/v1/commands/${crypto.randomUUID()}`)).status).toBe(404);
      expect((await fetch(`${base}/v1/commands?userAddress=${u.address}&limit=1000`)).status).toBe(400);
    });

    it("tells the backend a command arrived (NOTIFY commands_created)", async () => {
      const u = newUser();
      await setupApprovedAgent(u);
      const postgres = (await import("postgres")).default;
      const listener = postgres(process.env.DATABASE_URL!);
      const got = new Promise<string>((resolve) => void listener.listen("commands_created", resolve));
      await new Promise((r) => setTimeout(r, 200));
      const { command: c } = await (await command(u, { type: "transfer", accountAddress: u.hl, direction: "spot_to_perp", amountUsdc: "1" })).json();
      expect(await got).toBe(c.id);
      await listener.end();
    });
  });
});
