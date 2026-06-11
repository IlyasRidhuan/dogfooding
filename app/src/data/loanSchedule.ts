/* JS mirror of the lending contract's amortised schedule math (lending_contract/src/main.nr).
 *
 * The Noir versions are `#[contract_library_method]`s (not callable from JS), so we replicate their
 * exact integer/u128 arithmetic here to derive per-payment + total figures for a LoanNote read back
 * via the get_active_loans getter. Keep this in lockstep with the Noir math: same operation ordering,
 * same fixed-point scale, same ceil-divisions, same "final payment clears the residual" rule. Works
 * for ANY principal/rate/term — the schedule never assumes divisibility.
 */

// Mirrors the contract's global SECS_PER_YEAR (365 days).
export const SECS_PER_YEAR = 31_536_000n;
// Mirrors the contract's RATE_SCALE: fixed-point scale (1e9) for the periodic rate and (1+i)^N.
export const RATE_SCALE = 1_000_000_000n;

export interface LoanTermsRaw {
  principal: bigint; // u128, in whole USDC units (the contract stores principal unscaled)
  aprInBps: bigint; // u32
  durationSecs: bigint; // u64
  freqSecs: bigint; // u64
}

export interface LoanScheduleComputed {
  numberOfPayments: bigint;
  periodicRateScaled: bigint; // periodic rate i, scaled by RATE_SCALE
  payment: bigint; // fixed amortised payment per period (the final period may be smaller)
  totalOwed: bigint; // sum of all payments over the life of the loan
}

// ceil(a / b), matching the contract's ceil_div. b is assumed non-zero.
function ceilDiv(a: bigint, b: bigint): bigint {
  return (a + b - 1n) / b;
}

// Periodic interest rate i = (apr / 10_000) * (freq / year), scaled by RATE_SCALE.
function periodicRateScaled(t: LoanTermsRaw): bigint {
  return (t.aprInBps * t.freqSecs * RATE_SCALE) / (10_000n * SECS_PER_YEAR);
}

// Fixed amortised payment P = principal * i * (1+i)^N / ((1+i)^N - 1), in whole token units.
// Zero rate degrades to an even (ceil) split of the principal.
function amortisedPayment(principal: bigint, i: bigint, n: bigint): bigint {
  if (i === 0n) return ceilDiv(principal, n);
  const onePlusI = RATE_SCALE + i;
  let pow = RATE_SCALE; // (1+i)^N in RATE_SCALE fixed point
  for (let j = 0n; j < n; j++) pow = (pow * onePlusI) / RATE_SCALE;
  // P = principal * i * pow / (RATE_SCALE * (pow - RATE_SCALE)). Multiply before dividing so a small
  // principal*i (tiny daily rate) is not truncated to zero. Matches the contract ordering exactly.
  const num = principal * i * pow;
  const den = RATE_SCALE * (pow - RATE_SCALE);
  return ceilDiv(num, den);
}

/** Replicates `compute_schedule`. The contract asserts divisibility of term-by-frequency + non-zero
 *  frequency at creation, so here we just guard against divide-by-zero (a malformed/zero loan reads
 *  as zeros). */
export function computeSchedule(t: LoanTermsRaw): LoanScheduleComputed {
  const numberOfPayments = t.freqSecs === 0n ? 0n : t.durationSecs / t.freqSecs;
  if (numberOfPayments === 0n) {
    return { numberOfPayments: 0n, periodicRateScaled: 0n, payment: 0n, totalOwed: 0n };
  }
  const i = periodicRateScaled(t);
  const payment = amortisedPayment(t.principal, i, numberOfPayments);
  const rows = walkSchedule(t.principal, i, payment, numberOfPayments);
  const totalOwed = rows.reduce((sum, r) => sum + r.due, 0n);
  return { numberOfPayments, periodicRateScaled: i, payment, totalOwed };
}

// Walk the declining balance for every period and return each period's (due, principalPortion).
// Mirrors the contract's payment_split / total_owed_amount walk EXACTLY:
//  - Interest accrues in RATE_SCALE-scaled units and is only charged in whole token units as the
//    cumulative accrual crosses a unit boundary; the sub-unit remainder is carried, so high-frequency
//    low-rate loans (e.g. small daily loans) accrue their true interest instead of flooring to zero.
//  - Each period's principal is capped at the outstanding balance, so the schedule can never overdraw
//    (a tiny principal whose rounded payment would overshoot simply finishes early). The final period
//    clears whatever balance remains.
function walkSchedule(
  principal: bigint,
  i: bigint,
  payment: bigint,
  n: bigint,
): Array<{ due: bigint; principalPortion: bigint }> {
  const rows: Array<{ due: bigint; principalPortion: bigint }> = [];
  let balance = principal;
  let accrued = 0n; // total interest accrued so far, in RATE_SCALE-scaled units
  let charged = 0n; // total whole-unit interest charged so far
  for (let period = 1n; period <= n; period++) {
    accrued += balance * i;
    const interest = accrued / RATE_SCALE - charged; // newly-crossed whole units of interest
    charged += interest;
    const isFinal = period === n;
    const want = isFinal ? balance : payment > interest ? payment - interest : 0n;
    const principalPortion = want < balance ? want : balance; // never exceed the outstanding balance
    const due = isFinal ? balance + interest : interest + principalPortion;
    rows.push({ due, principalPortion });
    balance -= principalPortion;
  }
  return rows;
}

/** The k-th (1-based) payment's (due, principalPortion). Principal portions over the whole life
 *  telescope to exactly the principal. */
export function paymentSplit(
  principal: bigint,
  schedule: LoanScheduleComputed,
  k: bigint,
): { due: bigint; principalPortion: bigint } {
  const rows = walkSchedule(principal, schedule.periodicRateScaled, schedule.payment, schedule.numberOfPayments);
  return rows[Number(k) - 1] ?? { due: 0n, principalPortion: 0n };
}

/** Principal repaid after `count` payments (sum of the first `count` principal portions). Because the
 *  portions telescope, this equals principal once count reaches numberOfPayments. */
export function principalPaidAfter(
  principal: bigint,
  schedule: LoanScheduleComputed,
  count: bigint,
): bigint {
  const rows = walkSchedule(principal, schedule.periodicRateScaled, schedule.payment, schedule.numberOfPayments);
  const upTo = Number(count < schedule.numberOfPayments ? count : schedule.numberOfPayments);
  let paid = 0n;
  for (let k = 0; k < upTo; k++) paid += rows[k].principalPortion;
  return paid;
}
