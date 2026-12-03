import { createPublicClient, getAddress, http, parseAbi, zeroAddress, type Address } from "viem";
import { config } from "../config.js";
import { HYPERLIQUID_REQUEST_TIMEOUT_MS } from "../constants.js";
import { AppError } from "./errors.js";

const factoryAbi = parseAbi(["function accountToUser(address account) view returns (address)"]);

const client = createPublicClient({
  transport: http(config.hyperevm.rpcUrl, {
    timeout: HYPERLIQUID_REQUEST_TIMEOUT_MS,
    retryCount: 1,
  }),
});

/** Current owner of a protocol Account per `AccountFactory.accountToUser`, or null if it isn't one. */
export async function getAccountOwner(account: Address): Promise<Address | null> {
  let owner: Address;
  try {
    owner = await client.readContract({
      address: config.accountFactoryAddress,
      abi: factoryAbi,
      functionName: "accountToUser",
      args: [account],
    });
  } catch {
    throw AppError.upstream("HyperEVM is unreachable");
  }
  return owner === zeroAddress ? null : getAddress(owner);
}

/**
 * The Account is the Hyperliquid account: its balances, positions and approved
 * agent all live under its address. Trading is only possible for the Account's
 * current owner, so every write that touches trading re-checks this on-chain.
 */
export async function assertAccountOwnedBy(account: Address, user: Address) {
  const owner = await getAccountOwner(account);
  if (!owner) {
    throw AppError.validation(
      `${account} is not an Account created by the protocol. Create an Account first.`,
    );
  }
  if (owner !== user) throw AppError.forbidden("Account belongs to another user");
}
