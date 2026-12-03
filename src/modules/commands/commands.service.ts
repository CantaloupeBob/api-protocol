import { and, count, desc, eq, inArray } from "drizzle-orm";
import type { Address } from "viem";
import { COMMAND_LIMITS } from "../../constants.js";
import { db } from "../../db/client.js";
import { commands, type Command } from "../../db/schema.js";
import { AppError } from "../../lib/errors.js";
import { assertTradable, getExposureDetail } from "../../lib/hyperliquid.js";
import { requireApprovedAgent } from "../agents/agents.service.js";
import type { CreateCommandBody } from "./commands.schemas.js";

export function toCommandDto(c: Command) {
  const { hlAccountAddress, ...rest } = c;
  return { ...rest, accountAddress: hlAccountAddress as Address };
}

async function findCommand(id: string) {
  const [c] = await db.select().from(commands).where(eq(commands.id, id));
  if (!c) throw AppError.notFound("Command not found");
  return c;
}

export async function getCommand(id: string) {
  return toCommandDto(await findCommand(id));
}

export async function listCommands(
  userAddress: Address,
  opts: { accountAddress?: Address; status?: Command["status"]; limit: number },
) {
  const rows = await db
    .select()
    .from(commands)
    .where(
      and(
        eq(commands.userAddress, userAddress),
        opts.accountAddress ? eq(commands.hlAccountAddress, opts.accountAddress) : undefined,
        opts.status ? eq(commands.status, opts.status) : undefined,
      ),
    )
    .orderBy(desc(commands.createdAt))
    .limit(opts.limit);
  return rows.map(toCommandDto);
}

/**
 * Validates and queues a command for the Account's agent. The API doesn't talk to the exchange to execute anything:
 * be-protocol claims the `pending` row, signs with the agent, and writes the outcome back.
 *
 * Checks here are the ones that give an immediate, specific answer (owner, approved agent, known asset and leverage,
 * something to close / cancel, queue not flooded). Everything about live state (free margin, fills) is decided by
 * the backend at execution time and reported in `status` / `error` / `result`.
 */
export async function createCommand(userAddress: Address, body: CreateCommandBody) {
  const { accountAddress, type, ...params } = body;
  const agent = await requireApprovedAgent(userAddress, accountAddress);

  const [{ inFlight } = { inFlight: 0 }] = await db
    .select({ inFlight: count() })
    .from(commands)
    .where(
      and(eq(commands.hlAccountAddress, accountAddress), inArray(commands.status, ["pending", "running"])),
    );
  if (inFlight >= COMMAND_LIMITS.maxInFlightPerAccount) {
    throw AppError.conflict(
      `This Account already has ${inFlight} commands in progress; wait for them to finish.`,
    );
  }

  switch (body.type) {
    case "open_position":
      await assertTradable(body.asset, body.leverage);
      break;
    case "close_position": {
      const { positions } = await getExposureDetail(accountAddress);
      if (!positions.some((p) => p.coin === body.asset)) {
        throw AppError.conflict(`The Account has no open ${body.asset} position to close`);
      }
      break;
    }
    case "cancel_orders": {
      const { orderCoins } = await getExposureDetail(accountAddress);
      const open = body.asset ? orderCoins.filter((c) => c === body.asset).length : orderCoins.length;
      if (open === 0) {
        throw AppError.conflict(body.asset ? `No open ${body.asset} orders to cancel` : "No open orders to cancel");
      }
      break;
    }
    case "transfer":
      break;
  }

  const [row] = await db
    .insert(commands)
    .values({
      userAddress,
      hlAccountAddress: accountAddress,
      agentId: agent.id,
      type,
      params,
    })
    .returning();
  return toCommandDto(row!);
}
