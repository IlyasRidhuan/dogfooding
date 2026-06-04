import type { Cadence } from '@/state/ApplicationState';

/* Single-rate, single-product quote math.
 * Standard amortization at the fixed UNRUGD rate, prorated per the cadence.
 * Used by L1 (quote panel) and L2 (live result strip).
 */

export const UNRUGD_RATE = 7.2; // % APR — single rate, design invariant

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

export function calcQuote(amount: number, termMonths: number, cadence: Cadence): Quote {
  const periodsPerYear = PERIODS_PER_YEAR[cadence];
  const totalPeriods = Math.max(1, Math.round((termMonths / 12) * periodsPerYear));
  const periodRate = UNRUGD_RATE / 100 / periodsPerYear;

  const growth = Math.pow(1 + periodRate, totalPeriods);
  const perPayment =
    periodRate === 0 ? amount / totalPeriods : (amount * periodRate * growth) / (growth - 1);
  const totalPaid = perPayment * totalPeriods;
  const totalInterest = Math.max(0, totalPaid - amount);

  return { rate: UNRUGD_RATE, perPayment, totalInterest, totalPeriods, totalPaid, principal: amount };
}

export function termLabel(months: number): string {
  return `${months} mo`;
}
