/* JS mirror of the lending contract's `compute_schedule` (lending_contract/src/main.nr).
 *
 * The Noir version is a `#[contract_library_method]` (not callable from JS), so we replicate its
 * exact integer/u128 arithmetic here to derive per-payment + total figures for a LoanNote read back
 * via the get_active_loans getter. Keep this in lockstep with the Noir math.
 */

// Mirrors the contract's global SECS_PER_YEAR (365 days).
export const SECS_PER_YEAR = 31_536_000n;

export interface LoanTermsRaw {
  principal: bigint; // u128, in whole USDC units (the contract stores principal unscaled)
  aprInBps: bigint; // u32
  durationSecs: bigint; // u64
  freqSecs: bigint; // u64
}

export interface LoanScheduleComputed {
  numberOfPayments: bigint;
  totalOwed: bigint;
  repaymentAmount: bigint;
  principalPerRepayment: bigint;
}

/** Replicates `compute_schedule`. The contract asserts divisibility + non-zero frequency at
 *  creation, so here we just guard against divide-by-zero (a malformed/zero loan reads as zeros). */
export function computeSchedule(t: LoanTermsRaw): LoanScheduleComputed {
  const numberOfPayments = t.freqSecs === 0n ? 0n : t.durationSecs / t.freqSecs;
  // interest = principal * apr_in_bps * duration / (10_000 * SECS_PER_YEAR)  (single equation,
  // matching the contract's reformulation to limit integer truncation).
  const interest = (t.principal * t.aprInBps * t.durationSecs) / (10_000n * SECS_PER_YEAR);
  const totalOwed = t.principal + interest;
  return {
    numberOfPayments,
    totalOwed,
    repaymentAmount: numberOfPayments === 0n ? 0n : totalOwed / numberOfPayments,
    principalPerRepayment: numberOfPayments === 0n ? 0n : t.principal / numberOfPayments,
  };
}
