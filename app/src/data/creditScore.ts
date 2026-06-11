/* JS mirror of the lending contract's credit-score -> credit-limit mapping
 * (lending_contract/src/main.nr `credit_limit_for_score`). Keep in lockstep: same clamp, same
 * integer math (multiply before dividing, floor), same round-to-nearest-100.
 *
 * A credit-agency score (FICO-style 300..850) maps linearly to a credit-limit band ($500..$20,000):
 *   limit = MIN_LIMIT + (score - MIN_SCORE) * (MAX_LIMIT - MIN_LIMIT) / (MAX_SCORE - MIN_SCORE)
 */

export const MIN_SCORE = 300;
export const MAX_SCORE = 850;
export const MIN_LIMIT = 500;
export const MAX_LIMIT = 20_000;

/** Maps a credit score to its credit limit (whole token units), clamped + rounded to nearest $100.
 *  Integer arithmetic mirrors the Noir u128 math exactly. */
export function creditLimitForScore(score: number): number {
  const s = Math.max(MIN_SCORE, Math.min(Math.trunc(score), MAX_SCORE));
  const raw = MIN_LIMIT + Math.floor(((s - MIN_SCORE) * (MAX_LIMIT - MIN_LIMIT)) / (MAX_SCORE - MIN_SCORE));
  return Math.floor((raw + 50) / 100) * 100;
}

/** Derive a FICO-range score from a set of contributing reputation-source weights: identity-only sits
 *  near the floor, all sources near the ceiling. (App-side; the contract just consumes the score.) */
export function scoreFromWeights(sumWeights: number, maxWeights: number): number {
  if (maxWeights <= 0) return MIN_SCORE;
  const pct = Math.min(1, Math.max(0, sumWeights / maxWeights));
  return Math.round(MIN_SCORE + pct * (MAX_SCORE - MIN_SCORE));
}
