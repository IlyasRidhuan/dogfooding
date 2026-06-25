/* Read the borrower's active loans from the lending contract and map them into the UI `Loan` shape.
 *
 * Loans live as private `LoanNote`s; we read them via the contract's `get_active_loans` utility
 * getter (runs in the PXE over the wallet's discovered notes). The human label isn't
 * on-chain, so it's pulled from browser state (loanClientStore) keyed by loan_id, and the derived
 * per-payment figures come from the JS mirror of `compute_schedule`.
 */

import type { LendingContract } from '@/aztec/artifacts/Lending';
import type { AztecAddress } from '@aztec/aztec.js/addresses';
import { Fr } from '@aztec/aztec.js/fields';
import type { LoanStatus } from '@/tokens';
import type { Loan } from './types';
import { computeSchedule } from './loanSchedule';
import { getLoanLabel } from './loanClientStore';

// 30-day "month", matching the app's cadence math (L3 SECS_PER_CADENCE.Monthly).
const MONTH_SECS = 2_592_000;

// Public loan-status codes — mirrors the contract globals (lending_contract: GOOD_STANDING..DEFAULT).
export const LoanStatusCode = {
  GOOD_STANDING: 0,
  CLOSED: 1,
  LATE: 2,
  CURED: 3,
  DEFAULT: 4,
} as const;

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

// The short, human-facing loan id shown in the UI + carried in routes (e.g. "L-1A2B3C"). Derived
// from the canonical loan_id hex; reversible only by matching against the borrower's loan set.
export const displayId = (loanIdHex: string): string => `L-${loanIdHex.slice(-6).toUpperCase()}`;

// Map a decoded LoanNote into the UI `Loan` (derives the schedule + pulls the browser-stored label).
export function toLoan(r: RawLoan): Loan {
  const sched = computeSchedule({
    principal: r.principal,
    aprInBps: r.aprInBps,
    durationSecs: r.durationSecs,
    freqSecs: r.freqSecs,
  });
  const principal = Number(r.principal);
  const paymentsTotal = Number(sched.numberOfPayments);
  const settled = paymentsTotal > 0 && r.paymentsMade >= paymentsTotal;
  // paid/remaining are principal-based (so paid + remaining = principal, matching the UI). Each
  // non-final payment repays the floored share; the final one absorbs principal % payments (mirrors
  // the contract), so a fully-settled loan reconciles to exactly `principal`.
  const paidAmount = settled ? principal : Number(sched.principalPerRepayment) * r.paymentsMade;
  const remaining = Math.max(0, principal - paidAmount);
  const nextDue = settled ? 0n : r.startTs + BigInt(r.paymentsMade + 1) * r.freqSecs;
  // The private note holds GOOD_STANDING / CURED / DEFAULT today (CURED = active again after a cure;
  // lateness currently lives only in the public map, overlaid by fetchActiveLoans). LATE is mapped
  // here too — dead today, but future-proofs a change that records LATE on the note.
  const status: LoanStatus = settled
    ? 'paid'
    : r.loanStatus === LoanStatusCode.DEFAULT
      ? 'default'
      : r.loanStatus === LoanStatusCode.LATE
        ? 'late'
        : 'on-track';

  return {
    id: displayId(r.loanIdHex),
    loanIdHex: r.loanIdHex,
    label: getLoanLabel(r.loanIdHex) ?? 'Untitled loan',
    principal,
    remaining,
    paidAmount,
    rate: Number(r.aprInBps) / 100,
    termMonths: Math.max(1, Math.round(Number(r.durationSecs) / MONTH_SECS)),
    monthlyPayment: Number(sched.repaymentAmount),
    paymentsMade: r.paymentsMade,
    paymentsTotal,
    nextDueDate: fmtDate(nextDue),
    finalPaymentDate: fmtDate(r.startTs + sched.numberOfPayments * r.freqSecs),
    status,
  };
}

// Read a loan's public status code (LoanStatusCode) from the `get_loan_status` getter. The public
// map is the authoritative lifecycle status — notably LATE only lives here (an overdue-but-unpaid
// loan's private note still reads GOOD_STANDING/CURED; the note never records LATE).
export async function fetchLoanStatus(lending: LendingContract, owner: AztecAddress, loanIdHex: string): Promise<number> {
  const sim = await lending.methods.get_loan_status(Fr.fromString(loanIdHex)).simulate({ from: owner });
  const result = (sim as { result?: unknown }).result ?? sim;
  return Number(toBig((result as Record<string, unknown>).loan_status));
}

// The borrower's active loans, mapped for the dashboard. Overlays the public status so the dashboard
// reflects the real lifecycle (CURED renders as on-track; best-effort on a read error).
export async function fetchActiveLoans(lending: LendingContract, owner: AztecAddress): Promise<Loan[]> {
  const raws = await fetchLoanNotes(lending, owner);
  return Promise.all(
    raws.map(async (r) => {
      const loan = toLoan(r);
      const code = await fetchLoanStatus(lending, owner, r.loanIdHex).catch(() => null);
      if (code !== null && loan.status !== 'paid') {
        loan.status =
          code === LoanStatusCode.DEFAULT ? 'default' : code === LoanStatusCode.LATE ? 'late' : 'on-track';
      }
      return loan;
    }),
  );
}

// Keeper / dev triggers for the default flow. `mark_loan_late` marks an overdue loan LATE;
// `mark_default` marks it DEFAULT after the grace window (both accept a GOOD_STANDING/LATE/CURED loan).
// Both are permissionless and only succeed once sandbox time has passed the loan's next_heartbeat_ts
// (+ DEFAULT_GRACE_SECS for default) — so testing them needs the sandbox clock advanced.
export async function markLoanLate(lending: LendingContract, loanIdHex: string, from: AztecAddress) {
  await lending.methods.mark_loan_late(Fr.fromString(loanIdHex)).send({ from });
}
export async function markDefault(lending: LendingContract, loanIdHex: string, from: AztecAddress) {
  await lending.methods.mark_default(Fr.fromString(loanIdHex)).send({ from });
}

// Set of canonical loan_id hexes — used to detect the newly-created loan after a draw-down.
export async function activeLoanIdSet(lending: LendingContract, owner: AztecAddress): Promise<Set<string>> {
  return new Set((await fetchLoanNotes(lending, owner)).map((n) => n.loanIdHex));
}

// MW Note: most of the below Claude generated for screens!

// Find the raw LoanNote behind a short display id (e.g. from a route param). null if not found.
export async function fetchRawLoanByDisplayId(
  lending: LendingContract,
  owner: AztecAddress,
  id: string,
): Promise<RawLoan | null> {
  const notes = await fetchLoanNotes(lending, owner);
  return notes.find((n) => displayId(n.loanIdHex) === id) ?? null;
}

// The borrower's credit line (private CreditLineNote), read via the get_credit_line getter.
export interface CreditLine {
  limit: bigint;
  drawn: bigint;
  available: bigint; // limit - drawn (floored at 0)
  status: number; // CreditLineNote.status (1 = active, etc.)
}

/** The borrower's credit line, or null if none has been opened yet (no note to read). */
export async function fetchCreditLine(lending: LendingContract, owner: AztecAddress): Promise<CreditLine | null> {
  try {
    const sim = await lending.methods.get_credit_line(owner).simulate({ from: owner });
    const n = ((sim as { result?: unknown }).result ?? sim) as Record<string, unknown>;
    const limit = toBig(n.limit);
    const drawn = toBig(n.drawn);
    return { limit, drawn, available: limit > drawn ? limit - drawn : 0n, status: Number(toBig(n.status)) };
  } catch {
    return null; // credit line not opened yet
  }
}

// A RepaymentReceipt decoded from the contract (minted once, on full repayment).
export interface RawReceipt {
  loanIdHex: string;
  principal: bigint;
  aprInBps: bigint;
  durationSecs: bigint;
  freqSecs: bigint;
  totalRepaid: bigint;
  loanStatus: number;
}

// Call the lending `get_repayment_receipts` utility getter and decode the returned BoundedVec.
export async function fetchReceipts(lending: LendingContract, owner: AztecAddress): Promise<RawReceipt[]> {
  const sim = await lending.methods.get_repayment_receipts(owner).simulate({ from: owner });
  const result = (sim as { result?: unknown }).result ?? sim;
  const bv = result as { storage?: unknown[]; len?: unknown };
  const items: unknown[] = Array.isArray(result) ? result : (bv.storage ?? []);
  const len = bv.len !== undefined ? Number(toBig(bv.len)) : items.length;

  const out: RawReceipt[] = [];
  for (let i = 0; i < len && i < items.length; i++) {
    const n = items[i] as Record<string, unknown>;
    // Skip empty BoundedVec slots (a real loan_id is a nonzero poseidon hash).
    if (toBig(n.loan_id) === 0n) continue;
    const terms = n.loan_terms as Record<string, unknown>;
    out.push({
      loanIdHex: toHex(n.loan_id),
      principal: toBig(terms.principal),
      aprInBps: toBig(terms.apr_in_bps),
      durationSecs: toBig(terms.loan_duration_in_secs),
      freqSecs: toBig(terms.payment_freq_in_secs),
      totalRepaid: toBig(n.total_repaid),
      loanStatus: Number(toBig(n.loan_status)),
    });
  }
  return out;
}

// Find the repayment receipt behind a short display id (a loan is "closed" iff a receipt exists).
export async function fetchReceiptByDisplayId(
  lending: LendingContract,
  owner: AztecAddress,
  id: string,
): Promise<RawReceipt | null> {
  const receipts = await fetchReceipts(lending, owner);
  return receipts.find((r) => displayId(r.loanIdHex) === id) ?? null;
}

// Summary for the completion screen, derived from a (closed-loan) repayment receipt.
export interface CompletionSummary {
  /** On-chain loan id (Fr hex) — keys client-side payment history for the diamonds. */
  loanIdHex: string;
  label: string;
  paymentsTotal: number;
  totalPaid: number;
  totalInterest: number;
  termMonths: number;
  /** The final payment (absorbs rounding dust), mirroring repay. */
  lastPayment: number;
  rate: number;
  /** Loan missed a payment but cured it in time (receipt stored CURED) — reduces the rep increase. */
  wasCured: boolean;
}

export function completionSummary(r: RawReceipt): CompletionSummary {
  const sched = computeSchedule({
    principal: r.principal,
    aprInBps: r.aprInBps,
    durationSecs: r.durationSecs,
    freqSecs: r.freqSecs,
  });
  const n = Number(sched.numberOfPayments);
  const last = Number(sched.totalOwed - sched.repaymentAmount * BigInt(Math.max(0, n - 1)));
  return {
    loanIdHex: r.loanIdHex,
    label: getLoanLabel(r.loanIdHex) ?? 'Untitled loan',
    paymentsTotal: n,
    totalPaid: Number(r.totalRepaid),
    totalInterest: Number(r.totalRepaid - r.principal),
    termMonths: Math.max(1, Math.round(Number(r.durationSecs) / MONTH_SECS)),
    lastPayment: last,
    rate: Number(r.aprInBps) / 100,
    // The receipt carries CURED when the loan was repaid late-but-in-time (vs CLOSED for a clean
    // payoff), which drives the reduced reputation increase on the completion screen.
    wasCured: r.loanStatus === LoanStatusCode.CURED,
  };
}

// Preview of the *next* repayment, for the pay screen's "you're paying / after this payment" panels.
export interface NextPayment {
  amount: number;
  principal: number;
  interest: number;
  /** This payment settles the loan (the contract closes it). */
  isFinal: boolean;
  afterRemaining: number;
  afterPaymentsLeft: number;
  paymentsTotal: number;
  afterNextDue: string;
  finalPaymentDate: string;
}

/* Derive the *next* repayment of a loan, mirroring the contract's `repay` branch
 * (lending_contract/src/main.nr): a normal payment is `repaymentAmount`, but the final payment
 * absorbs any rounding dust so the borrower pays exactly `totalOwed` over the term. The
 * principal/interest split is reported against `principalPerRepayment` (what the vault decrements
 * `total_value_of_loans` by), matching the contract's `principal_amount` argument. */
export function nextPayment(r: RawLoan): NextPayment {
  const sched = computeSchedule({
    principal: r.principal,
    aprInBps: r.aprInBps,
    durationSecs: r.durationSecs,
    freqSecs: r.freqSecs,
  });
  const paymentsTotal = Number(sched.numberOfPayments);
  const made = r.paymentsMade;
  const isFinal = made + 1 >= paymentsTotal;

  // Contract: final amount = total_owed - repayment_amount * current_payment_count.
  const amountBig = isFinal
    ? sched.totalOwed - sched.repaymentAmount * BigInt(made)
    : sched.repaymentAmount;
  const principalBig = sched.principalPerRepayment;

  const amount = Number(amountBig);
  const principal = Math.min(amount, Number(principalBig));
  const afterMade = made + 1;
  const nextDue = isFinal ? 0n : r.startTs + BigInt(afterMade + 1) * r.freqSecs;

  return {
    amount,
    principal,
    interest: Math.max(0, amount - principal),
    isFinal,
    afterRemaining: Math.max(0, Number(r.principal) - Number(principalBig) * afterMade),
    afterPaymentsLeft: paymentsTotal - afterMade,
    paymentsTotal,
    afterNextDue: fmtDate(nextDue),
    finalPaymentDate: fmtDate(r.startTs + sched.numberOfPayments * r.freqSecs),
  };
}
