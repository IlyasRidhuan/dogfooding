/* The pool / lender-position reads, composed into ONE cached resource shared by the lender overview
 * and deposit screens (resourceCache.ts). Lifting them here means:
 *   - navigating overview <-> deposit reuses the same cache entry (instant, no fixture flash);
 *   - each sub-read fails INDEPENDENTLY (logged, `readFailed` set) instead of one rejection wiping
 *     the batch — same resilience the old per-screen `refreshPool` had;
 *   - the fetcher never throws, so the resource resolves to a (possibly partial) PoolSummary; a
 *     wholly-failed read is a non-null summary whose fields are null + readFailed=true, which the
 *     screens render as fixtures-with-a-demo-note.
 *
 * A field is `null` only when ITS read failed; on success every field is populated, so the screens'
 * `?? fixture` fallbacks now fire only on read failure (the honest demo-data case), never mid-load.
 */

import { useResource, refreshResource, type ResourceState } from './resourceCache';
import { fetchPortfolioFlows, type PortfolioFlows } from './shareCostBasis';
import { baseUnitsToUsd } from './money';
import type { AztecEnv } from '@/aztec';
import { useAztec } from '@/aztec/AztecProvider';

export interface PoolSummary {
  /** Lender's spendable USDC (public balance). */
  lenderBal: number | null;
  /** Assets per share (NAV), probed at 1e9 shares to keep sub-cent precision. */
  sharePrice: number | null;
  /** Lender's pool shares (whole units). */
  sharesOwned: number | null;
  /** Total LP shares in circulation. */
  shareSupply: number | null;
  /** Vault's liquid USDC available to lend. */
  vaultLiquid: number | null;
  /** Principal currently out on loan. */
  poolLoans: number | null;
  /** Vault's total assets (liquid + loans). */
  poolAssets: number | null;
  /** Lifetime recorded loan write-downs (reads 0 until mark_default writes it). */
  poolDefaults: number | null;
  /** Deposit/withdrawal flows + pool loan stats from public Transfer logs. */
  flows: PortfolioFlows | null;
  /** True if ANY sub-read failed — surfaces a "showing demo data" note. */
  readFailed: boolean;
}

type PoolEnv = Pick<AztecEnv, 'token' | 'shares' | 'vault' | 'accounts'>;

const num = (s: unknown): number => Number((s as { result?: unknown }).result ?? s);

/** Run all pool reads independently; never throws (partial result + readFailed on any failure). */
async function fetchPoolSummary(env: PoolEnv): Promise<PoolSummary> {
  const { token, shares, vault, accounts } = env;
  const owner = accounts.lender.address;
  let readFailed = false;

  // Each read resolves to its value or null (logging + flagging on failure) so one rejection can't
  // wipe the batch — matching the old refreshPool's independent-read behaviour.
  const read = async <T>(label: string, fn: () => Promise<T>): Promise<T | null> => {
    try {
      return await fn();
    } catch (e) {
      console.warn(`pool read failed: ${label}`, e);
      readFailed = true;
      return null;
    }
  };

  const [
    lenderBal,
    sharePrice,
    sharesOwned,
    shareSupply,
    vaultLiquid,
    poolLoans,
    poolAssets,
    poolDefaults,
    flows,
  ] = await Promise.all([
    // ASSET amounts are 4dp base units -> ÷10^4 to dollars (baseUnitsToUsd).
    read('wallet balance', async () => baseUnitsToUsd(num(await token.methods.balance_of_public(owner).simulate({ from: owner })))),
    // SHARE PRICE stays raw: it's base-units-of-assets per share (≈1 at par). The lender screens
    // multiply (display shares) × this to get a dollar position value — see the share-scaling note.
    // convert_to_assets truncates integer division, so probe with 1e9 shares and divide back out —
    // a 1e6 probe rounds away the ~1e-5 price moves a single small repayment produces.
    read('share price', async () =>
      num(await vault.methods.convert_to_assets(1_000_000_000n).simulate({ from: owner })) / 1_000_000_000,
    ),
    // SHARE COUNTS are scaled ÷10^4 for display (1 "display share" = 10^4 raw ≈ $1 at par), keeping
    // the lender UI in familiar magnitudes and consistent with the raw share price above.
    read('shares owned', async () => baseUnitsToUsd(num(await shares.methods.balance_of_public(owner).simulate({ from: owner })))),
    read('share supply', async () => baseUnitsToUsd(num(await shares.methods.total_supply().simulate({ from: owner })))),
    read('vault liquidity', async () =>
      baseUnitsToUsd(num(await token.methods.balance_of_public(vault.address).simulate({ from: owner }))),
    ),
    read('loans outstanding', async () => baseUnitsToUsd(num(await vault.methods.total_value_of_loans().simulate({ from: owner })))),
    read('total assets', async () => baseUnitsToUsd(num(await vault.methods.total_assets().simulate({ from: owner })))),
    read('pool defaults', async () => baseUnitsToUsd(num(await vault.methods.total_value_of_defaults().simulate({ from: owner })))),
    read('portfolio flows', () => fetchPortfolioFlows(token.address, shares.address, vault.address, owner)),
  ]);

  return {
    lenderBal,
    sharePrice,
    sharesOwned,
    shareSupply,
    vaultLiquid,
    poolLoans,
    poolAssets,
    poolDefaults,
    flows,
    readFailed,
  };
}

const poolKey = (env: PoolEnv): string => `pool:${env.accounts.lender.address.toString()}`;

/** Cached, polled pool/position summary for the lender screens. */
export function usePoolSummary(): ResourceState<PoolSummary> {
  const env = useAztec();
  return useResource<PoolSummary>(poolKey(env), () => fetchPoolSummary(env), { pollMs: 8_000 });
}

/** Imperatively refresh the shared pool cache (e.g. right after a deposit tx mines). Resolves when
 *  the re-read completes, so callers can then read post-tx balances. */
export function refreshPoolSummary(env: PoolEnv): Promise<void> {
  return refreshResource<PoolSummary>(poolKey(env), () => fetchPoolSummary(env));
}
