/* Money scaling — the single source of truth for the app<->contract amount boundary.
 *
 * Convention: on-chain token/USDC amounts are integer BASE UNITS where
 *   base_units = round(displayDollars * 10^USDC_DECIMALS)
 * so $1 = 10_000 units and the smallest representable amount is $0.0001.
 *
 * The Noir contracts treat amounts as opaque u128, so all scaling lives here:
 *  - usdToBaseUnits: dollars -> bigint base units (use when sending to a contract)
 *  - baseUnitsToUsd: bigint/number base units -> dollars (use when displaying a contract read)
 *  - fmtUsd: format dollars for display (up to 4dp, trailing zeros trimmed)
 *
 * Share COUNTS are also divided by SCALE for display (a "display share" = 10^4 raw shares ≈ $1 at
 * par), so the lender screens read in familiar magnitudes; see usePoolSummary / shareCostBasis.
 */

export const USDC_DECIMALS = 4;
const SCALE = 10 ** USDC_DECIMALS; // 10_000

/** Display dollars -> on-chain integer base units. Rounds to the nearest base unit ($0.0001). */
export function usdToBaseUnits(usd: number): bigint {
  return BigInt(Math.round(usd * SCALE));
}

/** On-chain integer base units -> display dollars. Accepts bigint or number. */
export function baseUnitsToUsd(base: bigint | number): number {
  return Number(base) / SCALE;
}

/** Format a dollar amount: up to 4 decimals, trailing zeros trimmed so whole dollars read clean. */
export function fmtUsd(usd: number): string {
  const s = usd.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: USDC_DECIMALS });
  return `$${s}`;
}
