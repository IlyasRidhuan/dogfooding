/* Reconstructs the lender's portfolio flows AND pool-wide loan stats from PUBLIC Transfer logs —
 * no browser storage.
 *
 * A deposit_public_to_public tx emits exactly two public Transfer events:
 *   shares token: { from: 0x0, to: depositor, amount: shares }   (the mint)
 *   asset token:  { from: depositor, to: vault, amount: assets } (the pull)
 * Both land in the SAME tx, so per-deposit price = assets / shares directly — no historical
 * total_assets/total_supply reads needed. Average purchase price = Σassets-in / Σshares-in over
 * purchases only (withdrawals don't move the average; cost basis of CURRENT holdings = current
 * shares × average). The vault's locked initial deposit excludes itself: its mint goes to the
 * vault's own address, not the depositor.
 *
 * Withdrawals: a public withdrawal/redeem nets asset vault -> owner in a tx that also burns
 * shares. We sum those as `totalAssetsOut`, so total economic gain = current position value +
 * totalAssetsOut − totalAssetsIn.
 *
 * Loan disbursements (pool-wide): the vault's disburse_loan calls
 * transfer_public_to_private(vault, borrower, ...), whose public half emits
 *   asset token: { from: vault, to: PRIVATE_ADDRESS_MAGIC_VALUE, amount }
 * and touches the shares token NOT AT ALL. A lender withdrawal-to-private would emit the same
 * vault -> MAGIC asset transfer, but always alongside a shares burn in the same tx — so
 * "vault -> MAGIC with no shares-token event in the tx" identifies disbursements exactly.
 * (Repayments are MAGIC -> vault and never match.)
 *
 * Caveats: this works because deposits are public. A private deposit variant would not identify
 * the depositor in any log — that flow would need a browser-side txHash list (see loanLabels.ts
 * pattern). Likewise a withdrawal paid to a PRIVATE balance masks the recipient (vault -> MAGIC),
 * so it cannot be attributed to the owner and is not counted in totalAssetsOut.
 */

import { getPublicEvents } from '@aztec/aztec.js/events';
import { createAztecNodeClient } from '@aztec/aztec.js/node';
import type { AztecAddress } from '@aztec/aztec.js/addresses';
import { TokenContract, type Transfer } from '@/aztec/artifacts/Token';
import { AZTEC_NODE_URL } from '@/aztec/config';
import { baseUnitsToUsd } from './money';

export interface PortfolioFlows {
  /** Total USDC paid in across all deposits (whole token units). */
  totalAssetsIn: number;
  /** Total shares received across all deposits. */
  totalSharesIn: number;
  /** Average purchase price = totalAssetsIn / totalSharesIn (0 if no deposits yet). */
  avgPrice: number;
  /** Number of deposit txs found. */
  deposits: number;
  /** Total USDC paid back out vault -> owner (public withdrawals only — see caveat above). */
  totalAssetsOut: number;
  /** Unix seconds of the first deposit's block, or null if no deposits yet. */
  firstDepositTs: number | null;
  /** Pool-wide: number of loan disbursements (vault -> private borrower). */
  loansFunded: number;
  /** Pool-wide: total principal disbursed across those loans. */
  loansFundedTotal: number;
}

// One node client for all queries (the wallet keeps its own node handle protected).
let node: ReturnType<typeof createAztecNodeClient> | null = null;
const getNode = () => (node ??= createAztecNodeClient(AZTEC_NODE_URL));

const addrEq = (a: unknown, b: AztecAddress) => String(a) === b.toString();
const isZero = (a: unknown) => /^0x0*$/.test(String(a));
// Sentinel the token contract emits for the private side of a balance change
// (PRIVATE_ADDRESS_MAGIC_VALUE in token_contract/src/main.nr — sha224 of 'PRIVATE_ADDRESS').
const isPrivateMagic = (a: unknown) =>
  /^0x0*1ea7e01501975545617c2e694d931cb576b691a4a867fed81ebd3264$/.test(String(a));

interface TransferLog {
  event: Transfer;
  txHash: string;
  /** Branded BlockNumber straight from log metadata — passable to getBlockData as-is. */
  blockNumber: Parameters<ReturnType<typeof getNode>['getBlockData']>[0];
  blockNumberValue: number;
}

/** All Transfer events emitted by `contract`. Single query: the returned metadata drops the log
 *  index, so an `afterLog` pagination cursor can't be rebuilt from it — at demo scale the node's
 *  log cap is never hit, and if it ever is we warn instead of silently under-counting. */
async function allTransfers(contract: AztecAddress): Promise<TransferLog[]> {
  const { events, maxLogsHit } = await getPublicEvents<Transfer>(
    getNode(),
    TokenContract.events.Transfer,
    { contractAddress: contract },
  );
  if (maxLogsHit) {
    console.warn(`portfolio-flows: node capped Transfer logs for ${contract.toString()} — stats may be incomplete`);
  }
  return events.map((e) => ({
    event: e.event,
    txHash: e.metadata.txHash?.toString?.() ?? String(e.metadata.txHash),
    blockNumber: e.metadata.l2BlockNumber,
    blockNumberValue: Number(e.metadata.l2BlockNumber),
  }));
}

// Block timestamps are immutable — cache them so the 8s poll doesn't refetch headers.
const blockTsCache = new Map<number, number>();
async function blockTimestamp(log: TransferLog): Promise<number | null> {
  const cached = blockTsCache.get(log.blockNumberValue);
  if (cached !== undefined) return cached;
  const blockData = await getNode().getBlockData(log.blockNumber);
  if (!blockData) return null;
  const ts = Number(blockData.header.globalVariables.timestamp); // unix seconds
  blockTsCache.set(log.blockNumberValue, ts);
  return ts;
}

/** The depositor's deposit/withdrawal flows plus pool-wide disbursement stats, reconstructed from
 *  the public Transfer logs of the asset and shares tokens. */
export async function fetchPortfolioFlows(
  assetToken: AztecAddress,
  sharesToken: AztecAddress,
  vault: AztecAddress,
  owner: AztecAddress,
): Promise<PortfolioFlows> {
  const [shareTransfers, assetTransfers] = await Promise.all([
    allTransfers(sharesToken),
    allTransfers(assetToken),
  ]);

  // Shares minted to the depositor, summed per tx (with the tx's block for the first-deposit ts).
  const mintsByTx = new Map<string, { shares: number; log: TransferLog }>();
  for (const log of shareTransfers) {
    const { event, txHash } = log;
    if (isZero(event.from) && addrEq(event.to, owner)) {
      const prev = mintsByTx.get(txHash);
      mintsByTx.set(txHash, { shares: (prev?.shares ?? 0) + Number(event.amount), log });
    }
  }
  // Any shares-token activity at all marks a tx as a deposit/withdraw/redeem — never a disbursement.
  const txsWithShareActivity = new Set(shareTransfers.map((t) => t.txHash));

  // Net asset flow depositor -> vault per tx (netting handles the issue_* variants' refund leg).
  const assetsByTx = new Map<string, number>();
  for (const { event, txHash } of assetTransfers) {
    if (addrEq(event.from, owner) && addrEq(event.to, vault)) {
      assetsByTx.set(txHash, (assetsByTx.get(txHash) ?? 0) + Number(event.amount));
    } else if (addrEq(event.from, vault) && addrEq(event.to, owner)) {
      assetsByTx.set(txHash, (assetsByTx.get(txHash) ?? 0) - Number(event.amount));
    }
  }

  let totalAssetsIn = 0;
  let totalSharesIn = 0;
  let deposits = 0;
  let firstDepositLog: TransferLog | null = null;
  for (const [txHash, { shares, log }] of mintsByTx) {
    const assets = assetsByTx.get(txHash) ?? 0;
    if (shares <= 0 || assets <= 0) continue; // not a purchase (e.g. unrelated mint)
    totalAssetsIn += assets;
    totalSharesIn += shares;
    deposits++;
    if (firstDepositLog === null || log.blockNumberValue < firstDepositLog.blockNumberValue) {
      firstDepositLog = log;
    }
  }

  // Withdrawals: txs whose net owner<->vault asset flow is vault -> owner (no purchase netting).
  let totalAssetsOut = 0;
  for (const [, net] of assetsByTx) {
    if (net < 0) totalAssetsOut += -net;
  }

  // Pool-wide disbursements: vault -> MAGIC on the asset token, in txs with no shares activity.
  let loansFunded = 0;
  let loansFundedTotal = 0;
  for (const { event, txHash } of assetTransfers) {
    if (
      addrEq(event.from, vault) &&
      isPrivateMagic(event.to) &&
      !txsWithShareActivity.has(txHash)
    ) {
      loansFunded++;
      loansFundedTotal += Number(event.amount);
    }
  }

  const firstDepositTs = firstDepositLog ? await blockTimestamp(firstDepositLog) : null;

  return {
    // ASSET totals are 4dp base units -> ÷10^4 to dollars for display/yield math.
    totalAssetsIn: baseUnitsToUsd(totalAssetsIn),
    totalSharesIn,
    // avgPrice is base-assets per RAW share — computed from the raw sums, so it's scale-invariant
    // (≈1 at par). Kept raw so `displayShares × avgPrice` yields dollars in the lender screens.
    avgPrice: totalSharesIn > 0 ? totalAssetsIn / totalSharesIn : 0,
    deposits,
    totalAssetsOut: baseUnitsToUsd(totalAssetsOut),
    firstDepositTs,
    loansFunded,
    loansFundedTotal: baseUnitsToUsd(loansFundedTotal),
  };
}
