/* Real on-chain reads for balances, the vault pool, and the borrower's credit line. These reflect
 * the same txs the app already sends (draw/repay/deposit/redeem), so the UI numbers are live rather
 * than seeded. All amounts are whole (unscaled) USDC/share units, matching draw_down / deposits.
 *
 * Each helper just runs a `simulate` (utility/view, no proof, no tx) over a passed-in contract handle
 * — no node client of its own. SimulationResult carries the decoded return under `.result`.
 */
import type { AztecAddress } from '@aztec/aztec.js/addresses';
import type { TokenContract } from '@/aztec/artifacts/Token';
import type { VaultContract } from '@/aztec/artifacts/Vault';

const toBig = (x: unknown): bigint => {
  if (typeof x === 'bigint') return x;
  if (typeof x === 'number') return BigInt(Math.trunc(x));
  const v = x as { toBigInt?: () => bigint };
  if (v && typeof v.toBigInt === 'function') return v.toBigInt();
  return BigInt(String(x));
};

// A u128/view return from a simulate; the decoded value is under `.result`.
const readBig = async (
  interaction: { simulate: (o: { from: AztecAddress }) => Promise<unknown> },
  from: AztecAddress,
): Promise<bigint> => {
  const sim = await interaction.simulate({ from });
  return toBig((sim as { result?: unknown }).result ?? sim);
};

// --- Token balances ------------------------------------------------------------------------------

/** The owner's PRIVATE token balance (only their PXE can read it). E.g. a borrower's drawn USDC. */
export const balanceOfPrivate = (token: TokenContract, owner: AztecAddress): Promise<bigint> =>
  readBig(token.methods.balance_of_private(owner), owner);

/** The owner's public token balance (e.g. a lender's idle USDC, or pool shares held publicly). */
export const balanceOfPublic = (token: TokenContract, owner: AztecAddress): Promise<bigint> =>
  readBig(token.methods.balance_of_public(owner), owner);

// --- Vault (public pool accounting) ---------------------------------------------------------------

export interface PoolStats {
  /** Assets under management (idle + lent), whole USDC units. */
  totalAssets: bigint;
  /** Total pool shares outstanding. */
  sharesSupply: bigint;
  /** assets per share (≈ totalAssets / sharesSupply); rises as interest accrues to the pool. */
  sharePrice: number;
}

export async function fetchPoolStats(
  vault: VaultContract,
  shares: TokenContract,
  from: AztecAddress,
): Promise<PoolStats> {
  const totalAssets = await readBig(vault.methods.total_assets(), from);
  const sharesSupply = await readBig(shares.methods.total_supply(), from);
  const sharePrice = sharesSupply === 0n ? 1 : Number(totalAssets) / Number(sharesSupply);
  return { totalAssets, sharesSupply, sharePrice };
}

export interface LenderPosition {
  shares: bigint;
  /** Current redeemable value of those shares (convert_to_assets). */
  value: bigint;
}

export async function fetchLenderPosition(
  vault: VaultContract,
  shares: TokenContract,
  lender: AztecAddress,
): Promise<LenderPosition> {
  const held = await balanceOfPublic(shares, lender);
  const value = held === 0n ? 0n : await readBig(vault.methods.convert_to_assets(held), lender);
  return { shares: held, value };
}
