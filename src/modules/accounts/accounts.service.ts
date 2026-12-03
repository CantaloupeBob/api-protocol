import type { Address } from "viem";
import { getAddress } from "viem";
import { config } from "../../config.js";
import { HYPERLIQUID_REQUEST_TIMEOUT_MS } from "../../constants.js";
import { getAccountOwner } from "../../lib/chain.js";
import { AppError } from "../../lib/errors.js";

interface IndexedAccount {
  address: string;
  owner: string;
  createdAtBlock: string | null;
  createdAtTimestamp: string | null;
  createdTxHash: string | null;
}

const QUERY = `
  query ($owner: String!) {
    accounts(where: { owner: $owner }, orderBy: "createdAtBlock", orderDirection: "asc", limit: 100) {
      items { address owner createdAtBlock createdAtTimestamp createdTxHash }
    }
  }`;

/** Accounts the Ponder indexer (idx-protocol) lists for `ownerAddress`. */
async function queryIndexer(ownerAddress: Address): Promise<IndexedAccount[]> {
  if (!config.indexerUrl) throw AppError.unavailable("The account index isn't configured on this API");
  let res: Response;
  try {
    res = await fetch(`${config.indexerUrl}/graphql`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: QUERY, variables: { owner: ownerAddress.toLowerCase() } }),
      signal: AbortSignal.timeout(HYPERLIQUID_REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw AppError.upstream("The account index is unreachable");
  }
  const json = (await res.json().catch(() => null)) as {
    data?: { accounts: { items: IndexedAccount[] } };
    errors?: unknown;
  } | null;
  if (!res.ok || !json?.data) throw AppError.upstream("The account index returned an error");
  return json.data.accounts.items;
}

export function toAccountDto(a: IndexedAccount, verified: boolean) {
  return {
    address: getAddress(a.address),
    ownerAddress: getAddress(a.owner),
    txHash: a.createdTxHash,
    blockNumber: a.createdAtBlock === null ? null : Number(a.createdAtBlock),
    createdAt: a.createdAtTimestamp === null ? null : new Date(Number(a.createdAtTimestamp) * 1000).toISOString(),
    /** false when HyperEVM couldn't be reached, so ownership wasn't re-checked against the factory. */
    verified,
  };
}

/**
 * Accounts owned by `ownerAddress`. The indexer finds candidates (it follows the factory's CreateAccount events and
 * each Account's OwnershipTransferred); `AccountFactory.accountToUser` decides, so an index that is a few blocks behind
 * can never list an Account the user no longer owns. If HyperEVM is unreachable the indexed rows are returned
 * unverified rather than hiding the user's Accounts.
 *
 * The index lags the chain by seconds: an Account created a moment ago may not be listed yet. Clients that just
 * created one should remember it themselves.
 */
export async function listAccounts(ownerAddress: Address) {
  const rows = await queryIndexer(ownerAddress);

  const checked = await Promise.all(
    rows.map(async (row) => {
      try {
        return { row, owner: await getAccountOwner(getAddress(row.address)), verified: true };
      } catch {
        return { row, owner: ownerAddress, verified: false };
      }
    }),
  );

  return checked
    .filter(({ owner }) => owner === ownerAddress)
    .map(({ row, verified }) => toAccountDto(row, verified));
}
