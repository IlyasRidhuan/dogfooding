/* Read the borrower's active loans from the lending contract and map them into the UI `Loan` shape.
 *
 * Loans live as private `LoanNote`s; we read them via the contract's `get_active_loans` utility
 * getter (runs in the PXE over the wallet's discovered notes). The human label isn't
 * on-chain, so it's pulled from browser state (loanLabels) keyed by loan_id, and the derived
 * per-payment figures come from the JS mirror of `compute_schedule`.
 */

import type { LendingContract } from '@/aztec/artifacts/Lending';
import type { AztecAddress } from '@aztec/aztec.js/addresses';
import { Fr } from '@aztec/aztec.js/fields';
import type { LoanStatus } from '@/tokens';
import type { Loan } from './types';
import { computeSchedule, principalPaidAfter, paymentSplit } from './loanSchedule';
import { getLoanLabel } from './loanLabels';
import { baseUnitsToUsd } from './money';

// 30-day "month", matching the app's cadence math (L3 SECS_PER_CADENCE.Monthly).
const MONTH_SECS = 2_592_000;

// A LoanNote decoded from the contract (raw on-chain values).
export interface RawLoan {
  loanIdHex: string; // canonical 0x id — keys the label map
  principal: bigint;
  aprInBps: bigint;
  durationSecs: bigint;
  freqSecs: bigint;
  paymentsMade: number;
  startTs: bigint;
  loanStatus: number;
}

const toBig = (x: unknown): bigint => {
  if (typeof x === 'bigint') return x;
  if (typeof x === 'number') return BigInt(Math.trunc(x));
  const v = x as { toBigInt?: () => bigint };
  if (v && typeof v.toBigInt === 'function') return v.toBigInt();
  return BigInt(String(x));
};
const toHex = (x: unknown): string => `0x${toBig(x).toString(16)}`;

// Call the lending `get_active_loans` utility getter and decode the returned BoundedVec<LoanNote>.
export async function fetchLoanNotes(lending: LendingContract, owner: AztecAddress): Promise<RawLoan[]> {
  const sim = await lending.methods.get_active_loans(owner).simulate({ from: owner });
  const result = (sim as { result?: unknown }).result ?? sim;
  // BoundedVec<LoanNote, N> decodes as { storage, len }; defensively also accept a bare array.
  const bv = result as { storage?: unknown[]; len?: unknown };
  const items: unknown[] = Array.isArray(result) ? result : (bv.storage ?? []);
  const len = bv.len !== undefined ? Number(toBig(bv.len)) : items.length;

  const out: RawLoan[] = [];
  for (let i = 0; i < len && i < items.length; i++) {
    const n = items[i] as Record<string, unknown>;
    // Skip zero-padding slots: a BoundedVec's backing array is fixed-size, and a real loan_id is a
    // poseidon hash (never 0), so a 0 id means an empty slot (guards the bare-array decode path).
    if (toBig(n.loan_id) === 0n) continue;
    const terms = n.loan_terms as Record<string, unknown>;
    out.push({
      loanIdHex: toHex(n.loan_id),
      principal: toBig(terms.principal),
      aprInBps: toBig(terms.apr_in_bps),
      durationSecs: toBig(terms.loan_duration_in_secs),
      freqSecs: toBig(terms.payment_freq_in_secs),
      paymentsMade: Number(toBig(n.current_payment_count)),
      startTs: toBig(n.starting_timestamp),
      loanStatus: Number(toBig(n.loan_status)),
    });
  }
  return out;
}

const fmtDate = (unixSecs: bigint): string =>
  unixSecs <= 0n
    ? ''
    : new Date(Number(unixSecs) * 1000).toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      });

// Map a decoded LoanNote into the UI `Loan` (derives the schedule + pulls the browser-stored label).
export function toLoan(r: RawLoan): Loan {
  const sched = computeSchedule({
    principal: r.principal,
    aprInBps: r.aprInBps,
    durationSecs: r.durationSecs,
    freqSecs: r.freqSecs,
  });
  // The schedule runs on the raw base-unit principal (preserving Noir<->TS parity); only the FINAL
  // display figures are converted to dollars via baseUnitsToUsd (÷10^4).
  const principal = baseUnitsToUsd(r.principal);
  const paymentsTotal = Number(sched.numberOfPayments);
  // paid/remaining are principal-based (so paid + remaining = principal, matching the UI). With
  // amortisation the principal portion grows each period, so sum the actual per-period portions.
  const paidAmount = baseUnitsToUsd(principalPaidAfter(r.principal, sched, BigInt(r.paymentsMade)));
  const remaining = Math.max(0, principal - paidAmount);
  const totalOwed = baseUnitsToUsd(sched.totalOwed);
  const totalInterest = Math.max(0, totalOwed - principal);
  const settled = paymentsTotal > 0 && r.paymentsMade >= paymentsTotal;
  const nextDue = settled ? 0n : r.startTs + BigInt(r.paymentsMade + 1) * r.freqSecs;
  const status: LoanStatus = settled ? 'paid' : r.loanStatus === 0 ? 'on-track' : 'late';

  // The upcoming payment's principal/interest split (from the amortised schedule), plus the due date
  // of the payment after it — drives the pay/receipt screens.
  const nextK = r.paymentsMade + 1;
  const nextSplit = settled
    ? { due: 0n, principalPortion: 0n }
    : paymentSplit(r.principal, sched, BigInt(nextK));
  const nextPaymentPrincipal = baseUnitsToUsd(nextSplit.principalPortion);
  const nextPaymentInterest = baseUnitsToUsd(nextSplit.due - nextSplit.principalPortion);
  const afterNextDueDate =
    settled || nextK >= paymentsTotal ? '' : fmtDate(r.startTs + BigInt(nextK + 1) * r.freqSecs);

  // The MOST RECENT payment's split + scheduled date (payment number `paymentsMade`, 1-based) — the
  // receipt screen reads the loan AFTER the repay tx mined, so this is the payment it just receipted.
  const lastK = r.paymentsMade;
  const lastSplit =
    lastK > 0 ? paymentSplit(r.principal, sched, BigInt(lastK)) : { due: 0n, principalPortion: 0n };
  const lastPaymentPrincipal = baseUnitsToUsd(lastSplit.principalPortion);
  const lastPaymentInterest = baseUnitsToUsd(lastSplit.due - lastSplit.principalPortion);
  const lastDueDate = lastK > 0 ? fmtDate(r.startTs + BigInt(lastK) * r.freqSecs) : '';

  return {
    id: `L-${r.loanIdHex.slice(-6).toUpperCase()}`,
    loanIdHex: r.loanIdHex,
    label: getLoanLabel(r.loanIdHex) ?? 'Untitled loan',
    principal,
    remaining,
    paidAmount,
    rate: Number(r.aprInBps) / 100,
    termMonths: Math.max(1, Math.round(Number(r.durationSecs) / MONTH_SECS)),
    monthlyPayment: baseUnitsToUsd(sched.payment),
    paymentsMade: r.paymentsMade,
    paymentsTotal,
    nextDueDate: fmtDate(nextDue),
    finalPaymentDate: fmtDate(r.startTs + sched.numberOfPayments * r.freqSecs),
    status,
    totalOwed,
    totalInterest,
    nextPaymentPrincipal,
    nextPaymentInterest,
    afterNextDueDate,
    lastPaymentPrincipal,
    lastPaymentInterest,
    lastDueDate,
  };
}

// Public loan-status codes (lending contract globals) -> UI LoanStatus. The PRIVATE LoanNote's
// loan_status is set to GOOD_STANDING at draw_down and never updated, so late/default only exist in
// the PUBLIC loan_status map. We overlay that here. CURED (recovered after a late) reads as on-track.
const PUBLIC_STATUS_BY_CODE: Record<number, LoanStatus> = {
  0: 'on-track', // GOOD_STANDING
  1: 'paid', //     CLOSED
  2: 'late', //     LATE
  3: 'on-track', // CURED
  4: 'default', //  DEFAULT
};

// The borrower's active loans, mapped for the dashboard. The private note carries no live standing,
// so overlay each loan's PUBLIC status (get_loan_status) -- this is how late/default show up. A
// settled loan ('paid', derived from payments made) keeps that regardless of the public mirror.
export async function fetchActiveLoans(lending: LendingContract, owner: AztecAddress): Promise<Loan[]> {
  const loans = (await fetchLoanNotes(lending, owner)).map(toLoan);
  return Promise.all(
    loans.map(async (loan) => {
      if (loan.status === 'paid' || !loan.loanIdHex) return loan;
      try {
        const sim = await lending.methods.get_loan_status(Fr.fromHexString(loan.loanIdHex)).simulate({ from: owner });
        const result = ((sim as { result?: unknown }).result ?? sim) as Record<string, unknown>;
        const code = Number(toBig(result.loan_status ?? 0));
        const publicStatus = PUBLIC_STATUS_BY_CODE[code];
        return publicStatus ? { ...loan, status: publicStatus } : loan;
      } catch {
        return loan; // pre-feature loan / read error: keep the derived status
      }
    }),
  );
}

// The borrower's on-chain credit limit (CreditLineNote.limit, whole token units); 0 if no line open.
// This is the authoritative limit the contract enforces — UI should gate on it, not a hardcoded value.
export async function fetchCreditLimit(lending: LendingContract, owner: AztecAddress): Promise<number> {
  const sim = await lending.methods.get_credit_limit(owner).simulate({ from: owner });
  const result = (sim as { result?: unknown }).result ?? sim;
  // The on-chain limit is in 4dp base units; ÷10^4 to display dollars (matches creditScore.ts band).
  return baseUnitsToUsd(toBig(result));
}

// A single active loan by its UI id (e.g. "L-AB12CD"), or null if the borrower has no such loan.
export async function fetchLoanById(
  lending: LendingContract,
  owner: AztecAddress,
  id: string,
): Promise<Loan | null> {
  return (await fetchActiveLoans(lending, owner)).find((l) => l.id === id) ?? null;
}

// Truncate a full address for display: 0x71f4…a2c1.
export function fmtAddr(addr: string): string {
  return addr.length > 12 ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : addr;
}

// Set of canonical loan_id hexes — used to detect the newly-created loan after a draw-down.
export async function activeLoanIdSet(lending: LendingContract, owner: AztecAddress): Promise<Set<string>> {
  return new Set((await fetchLoanNotes(lending, owner)).map((n) => n.loanIdHex));
}
