import type { Cadence } from '@/state/ApplicationState';
import { computeSchedule } from './loanSchedule';

/* Single-rate, single-product quote math.
 *
 * The figures here mirror EXACTLY what the lending contract charges: the quote is derived from the
 * same amortised `computeSchedule` the contract enforces (integer/u128 math, seconds-prorated rate),
 * NOT an independent floating-point model. So the per-payment / interest a borrower sees at L1/L2 is
 * what draw_down + repay actually compute, to the token unit.
 *
 * Used by L1 (quote panel), L2 (live result strip) and L3 (which converts the quote into draw_down
 * terms). L3 MUST build draw_down's terms from SECS_PER_CADENCE + totalPeriods below, so the loan it
 * creates is the one that was quoted.
 */

export const UNRUGD_RATE = 7.2; // % APR — single rate, design invariant
export const UNRUGD_APR_BPS = Math.round(UNRUGD_RATE * 100); // 720 bps, as draw_down receives it

export interface Quote {
  rate: number;
  perPayment: number;
  totalInterest: number;
  totalPeriods: number;
  totalPaid: number;
  principal: number;
}

const PERIODS_PER_YEAR: Record<Cadence, number> = {
  Daily: 365,
  Weekly: 52,
  Monthly: 12,
};

// Seconds in one cadence period — the payment_freq_in_secs draw_down receives. The contract prorates
// the periodic rate by these seconds (30-day month, 7-day week) against SECS_PER_YEAR=365d, so using
// the same values here makes the quote's rate proration identical to the contract's. L3Confirm imports
// this so the drawn loan can never diverge from the quote.
export const SECS_PER_CADENCE: Record<Cadence, bigint> = {
  Daily: 86_400n,
  Weekly: 604_800n,
  Monthly: 2_592_000n,
};

// The lending contract caps a loan at MAX_PAYMENTS periods (lending_contract/src/main.nr). Combos that
// exceed it revert at draw_down, so the UI must not offer them.
export const MAX_PAYMENTS = 120;

/** Number of payment periods for a term+cadence — matches draw_down's number_of_payments. */
export function periodsFor(termMonths: number, cadence: Cadence): number {
  return Math.max(1, Math.round((termMonths / 12) * PERIODS_PER_YEAR[cadence]));
}

/** True if the term+cadence yields a loan the contract will accept (<= MAX_PAYMENTS payments). */
export function isTermCadenceValid(termMonths: number, cadence: Cadence): boolean {
  return periodsFor(termMonths, cadence) <= MAX_PAYMENTS;
}

export function calcQuote(amount: number, termMonths: number, cadence: Cadence): Quote {
  const totalPeriods = periodsFor(termMonths, cadence);
  const freqSecs = SECS_PER_CADENCE[cadence];
  const principal = BigInt(Math.max(0, Math.round(amount)));
  // Derive every figure from the SAME amortised schedule the contract computes (proven byte-for-byte
  // mirror in loanSchedule.ts), so perPayment/interest equal what repay charges. perPayment is the
  // fixed periodic payment (whole token units); the contract's final payment absorbs the residual.
  const sched = computeSchedule({
    principal,
    aprInBps: BigInt(UNRUGD_APR_BPS),
    durationSecs: freqSecs * BigInt(totalPeriods),
    freqSecs,
  });
  const totalPaid = Number(sched.totalOwed);
  const perPayment = Number(sched.payment);
  const totalInterest = Math.max(0, totalPaid - Number(principal));

  return { rate: UNRUGD_RATE, perPayment, totalInterest, totalPeriods, totalPaid, principal: amount };
}

export function termLabel(months: number): string {
  return `${months} mo`;
}
