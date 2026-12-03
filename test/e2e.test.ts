import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { fetchNonce, signHeaders, signedFetch } from "./helpers.js";

// Needs a migrated Postgres at TEST_DATABASE_URL (see vitest.config.ts); skipped otherwise.
const run = process.env.TEST_DATABASE_URL ? describe : describe.skip;

run("api (real HTTP + Postgres, Hyperliquid stubbed)", () => {
  let server: Server;
  let base: string;
  let sql: typeof import("../src/db/client.js").sql;
  let decryptSecret: typeof import("../src/lib/crypto.js").decryptSecret;

  // Stubbed Hyperliquid: market metadata + the set of agents each user has approved.
  const hlApproved = new Map<string, Set<string>>();
  const realFetch = globalThis.fetch;

  beforeAll(async () => {
    const { createApp } = await import("../src/app.js");
    const crypto = await import("../src/lib/crypto.js");
    ({ sql } = await import("../src/db/client.js"));
    decryptSecret = crypto.decryptSecret;
    await crypto.initCrypto(process.env.MASTER_KEY!);

    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (!String(url).includes("hyperliquid")) return realFetch(url, init);
      const req = JSON.parse(init!.body as string);
      if (req.type === "meta") {
        return Response.json({ universe: [{ name: "BTC", maxLeverage: 40 }] });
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

  type User = ReturnType<typeof newUser>;
  const newUser = () => privateKeyToAccount(generatePrivateKey());
  const setApproved = (u: User, agentAddress: string, approved: boolean) => {
    const set = hlApproved.get(u.address.toLowerCase()) ?? new Set<string>();
    approved ? set.add(agentAddress.toLowerCase()) : set.delete(agentAddress.toLowerCase());
    hlApproved.set(u.address.toLowerCase(), set);
  };
  const countTriggers = async (address: string) => {
    const [row] = await sql`select count(*)::int as n from triggers where user_address = ${address}`;
    return row!.n as number;
  };

  const createAgent = (u: User) =>
    signedFetch(base, u, { method: "POST", path: "/v1/agents", action: "agent:create", body: {} });
  const getAgent = (u: User) => fetch(`${base}/v1/agents?userAddress=${u.address}`);
  /** Creates an agent and marks it approved on (stubbed) Hyperliquid. */
  const setupApprovedAgent = async (u: User) => {
    const { agent } = await (await createAgent(u)).json();
    setApproved(u, agent.agentAddress, true);
    return agent;
  };

  const triggerBody = {
    asset: "BTC", isLong: true, sizeUsdc: "100", leverage: 5,
    condition: { type: "price_move", moveBps: 10, windowMs: 1000, direction: "down" },
  };
  const createTrigger = (u: User, body: unknown = triggerBody) =>
    signedFetch(base, u, { method: "POST", path: "/v1/triggers", action: "trigger:create", body });

  describe("authentication", () => {
    it("rejects requests without credentials", async () => {
      expect((await fetch(`${base}/v1/agents`, { method: "POST" })).status).toBe(401);
    });

    it("rejects a body that differs from what was signed", async () => {
      const res = await signedFetch(
        base, newUser(),
        { method: "POST", path: "/v1/agents", action: "agent:create", body: {} },
        { sneaky: true },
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
      const res = await signedFetch(base, newUser(), {
        method: "POST", path: "/v1/agents", action: "agent:create", body: {},
        timestamp: Date.now() - 10 * 60_000,
      });
      expect(res.status).toBe(401);
    });

    it("rejects replay of a captured request (nonce is single-use)", async () => {
      const u = newUser();
      const call = { method: "POST", path: "/v1/agents", action: "agent:create", body: {} } as const;
      const headers = await signHeaders(base, u, call, await fetchNonce(base, u.address));
      const send = () => fetch(`${base}/v1/agents`, { method: "POST", headers, body: "{}" });

      expect((await send()).status).toBe(201);
      expect((await send()).status).toBe(401);
    });

    it("rejects a nonce issued to another user", async () => {
      const [a, b] = [newUser(), newUser()];
      const headers = await signHeaders(
        base, b,
        { method: "POST", path: "/v1/agents", action: "agent:create", body: {} },
        await fetchNonce(base, a.address),
      );
      expect((await fetch(`${base}/v1/agents`, { method: "POST", headers, body: "{}" })).status).toBe(401);
    });
  });

  describe("agents", () => {
    it("creates an agent whose stored key the backend can decrypt, and exposes no secrets", async () => {
      const u = newUser();
      const res = await createAgent(u);
      expect(res.status).toBe(201);
      const raw = await res.text();
      expect(raw).not.toMatch(/encrypted|privateKey|dek/i);

      const { agent } = JSON.parse(raw);
      expect(agent).toMatchObject({ userAddress: u.address, status: "active" });
      expect(agent.name).toMatch(/^ap-/);

      const [row] = await sql`select * from agents where id = ${agent.id}`;
      const key = decryptSecret({
        encryptedValue: row!.encrypted_private_key,
        valueNonce: row!.private_key_nonce,
        encryptedDek: row!.encrypted_dek,
        dekNonce: row!.dek_nonce,
      });
      expect(privateKeyToAccount(key as `0x${string}`).address).toBe(agent.agentAddress);
    });

    it("GET returns the agent with its live Hyperliquid approval state; 404 when none", async () => {
      const u = newUser();
      expect((await getAgent(u)).status).toBe(404);

      const { agent } = await (await createAgent(u)).json();
      expect((await (await getAgent(u)).json()).agent).toEqual({ ...agent, approved: false });

      setApproved(u, agent.agentAddress, true);
      expect((await (await getAgent(u)).json()).agent.approved).toBe(true);
    });

    it("allows only one live agent per user", async () => {
      const u = newUser();
      expect((await createAgent(u)).status).toBe(201);
      expect((await createAgent(u)).status).toBe(409);
    });

    it("delete destroys the key, cancels the agent's triggers, and frees the user to create a new agent", async () => {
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
      expect((await getAgent(u)).status).toBe(404);
      expect((await createAgent(u)).status).toBe(201);
    });
  });

  describe("triggers", () => {
    it("requires an active agent that is approved on Hyperliquid", async () => {
      const u = newUser();
      expect((await createTrigger(u)).status).toBe(409); // no agent

      const { agent } = await (await createAgent(u)).json();
      expect((await createTrigger(u)).status).toBe(409); // not approved
      expect(await countTriggers(u.address)).toBe(0);

      setApproved(u, agent.agentAddress, true);
      const created = await createTrigger(u);
      expect(created.status).toBe(201);
      const { trigger } = await created.json();

      // Approval revoked on Hyperliquid: no new or edited triggers, but cancelling still works.
      setApproved(u, agent.agentAddress, false);
      expect((await createTrigger(u)).status).toBe(409);
      const call = (method: string, body?: unknown) =>
        signedFetch(base, u, {
          method, path: `/v1/triggers/${trigger.id}`, resource: trigger.id, body,
          action: method === "PATCH" ? "trigger:update" : "trigger:delete",
        });
      expect((await call("PATCH", { leverage: 3 })).status).toBe(409);
      expect((await call("DELETE")).status).toBe(200);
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
      const cases: [string, unknown][] = [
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
        await sql`insert into triggers (user_address, agent_id, asset, is_long, size_usdc, leverage, max_slippage_bps, condition_type, trigger_price, price_direction)
          select ${u.address}, id, 'BTC', true, 1, 1, 100, 'price', 1, 'above' from agents where user_address = ${u.address}`;
      }
      expect((await createTrigger(u)).status).toBe(409);
    });
  });
});
