/* Read the borrower's reputation figures from the contracts.
 *
 * - Credit scores live as private CreditScoreNotes in the credit agency (one per identity +
 *   reputation source); read via its `get_scores` utility getter.
 * - Repayment receipts live as private RepaymentReceipts in the lending pool (one per fully
 *   repaid loan); read via its `get_repayment_receipts` utility getter.
 * Both decode the same `{ storage, len }` BoundedVec shape fetchLoanNotes does.
 */

import type { CreditAgencyContract } from '@/aztec/artifacts/CreditAgency';
import type { LendingContract } from '@/aztec/artifacts/Lending';
import type { AztecAddress } from '@aztec/aztec.js/addresses';
import type { AztecEnv } from '@/aztec';
import { fetchCreditLimit, fetchLoanNotes } from './loans';
import { computeSchedule } from './loanSchedule';
import { scoreFromLimit } from './creditScore';

// Mirrors the contract's GOOD_STANDING loan status.
const GOOD_STANDING = 0;

const toBig = (x: unknown): bigint => {
  if (typeof x === 'bigint') return x;
  if (typeof x === 'number') return BigInt(Math.trunc(x));
  const v = x as { toBigInt?: () => bigint };
  if (v && typeof v.toBigInt === 'function') return v.toBigInt();
  return BigInt(String(x));
};

// Decode a utility getter's BoundedVec<T, N> result into the populated slots.
function decodeBoundedVec(sim: unknown): unknown[] {
  const result = (sim as { result?: unknown }).result ?? sim;
  const bv = result as { storage?: unknown[]; len?: unknown };
  const items: unknown[] = Array.isArray(result) ? result : (bv.storage ?? []);
  const len = bv.len !== undefined ? Number(toBig(bv.len)) : items.length;
  return items.slice(0, Math.min(len, items.length));
}

// A CreditScoreNote decoded from the credit agency (raw on-chain values).
export interface RawScore {
  id: bigint;
  reputationSourceId: number;
  score: number;
}

/** The owner's credit-score notes from the agency's `get_scores` utility getter. */
export async function fetchScores(
  creditAgency: CreditAgencyContract,
  owner: AztecAddress,
): Promise<RawScore[]> {
  const sim = await creditAgency.methods.get_scores(owner).simulate({ from: owner });
  const out: RawScore[] = [];
  for (const item of decodeBoundedVec(sim)) {
    const n = item as Record<string, unknown>;
    const id = toBig(n.id);
    const score = toBig(n.score);
    // Skip zero-padding slots: a real note has a non-zero subject id (a hash) and a score.
    if (id === 0n && score === 0n) continue;
    out.push({ id, reputationSourceId: Number(toBig(n.reputation_source_id)), score: Number(score) });
  }
  return out;
}

// A RepaymentReceipt decoded from the lending pool (raw on-chain values).
export interface RawReceipt {
  ownerId: bigint;
  principal: bigint;
  aprInBps: bigint;
  durationSecs: bigint;
  freqSecs: bigint;
  totalRepaid: bigint;
  loanStatus: number;
}

/** The owner's repayment receipts (one per fully repaid loan) via `get_repayment_receipts`. */
export async function fetchRepaymentReceipts(
  lending: LendingContract,
  owner: AztecAddress,
): Promise<RawReceipt[]> {
  const sim = await lending.methods.get_repayment_receipts(owner).simulate({ from: owner });
  const out: RawReceipt[] = [];
  for (const item of decodeBoundedVec(sim)) {
    const n = item as Record<string, unknown>;
    const ownerId = toBig(n.owner_id);
    const totalRepaid = toBig(n.total_repaid);
    // Skip zero-padding slots: a real receipt has a non-zero owner id (a hash) and repaid total.
    if (ownerId === 0n && totalRepaid === 0n) continue;
    const terms = n.loan_terms as Record<string, unknown>;
    out.push({
      ownerId,
      principal: toBig(terms.principal),
      aprInBps: toBig(terms.apr_in_bps),
      durationSecs: toBig(terms.loan_duration_in_secs),
      freqSecs: toBig(terms.payment_freq_in_secs),
      totalRepaid,
      loanStatus: Number(toBig(n.loan_status)),
    });
  }
  return out;
}

/** The number of payments a (fully repaid) receipt's loan ran for, via the schedule mirror. */
export function receiptPaymentCount(r: RawReceipt): number {
  return Number(
    computeSchedule({
      principal: r.principal,
      aprInBps: r.aprInBps,
      durationSecs: r.durationSecs,
      freqSecs: r.freqSecs,
    }).numberOfPayments,
  );
}

export interface RawStrike {
  /** H(subject id) the strike was completed under. */
  partialCommitment: string;
  value: number;
}

/** The borrower's strike notes (completed by the lending contract on default), via the agency's
 *  get_strikes utility. */
export async function fetchStrikes(
  creditAgency: CreditAgencyContract,
  owner: AztecAddress,
): Promise<RawStrike[]> {
  const sim = await creditAgency.methods.get_strikes(owner).simulate({ from: owner });
  const result = (sim as { result?: unknown }).result ?? sim;
  const bv = result as { storage?: unknown[]; len?: unknown };
  const items: unknown[] = Array.isArray(result) ? result : (bv.storage ?? []);
  const len = bv.len !== undefined ? Number(toBig(bv.len)) : items.length;
  const out: RawStrike[] = [];
  for (let i = 0; i < len && i < items.length; i++) {
    const n = items[i] as Record<string, unknown>;
    const value = toBig(n.value ?? 0);
    const pc = toBig(n.partial_commitment ?? 0);
    if (pc === 0n && value === 0n) continue; // zero-padding slot
    out.push({ partialCommitment: `0x${pc.toString(16)}`, value: Number(value) });
  }
  return out;
}

export interface ReputationSummary {
  /** Composite recorded score (sum of the agency's score notes); null if none recorded yet. */
  score: number | null;
  /** On-chain credit limit (CreditLineNote.limit); 0 if no line is open. */
  limit: number;
  /** Total strike value (defaults recorded against the subject); subtracted from the score. */
  strikeTotal: number;
  /** Number of strikes (defaults) recorded against the subject. */
  strikeCount: number;
  /** Payments made so far across active loans + fully repaid loans. */
  paymentsMade: number;
  /** Same sum, counting only loans/receipts in good standing. */
  paymentsOnTime: number;
}

/** The score the reputation screens display: the recorded composite score, else the band inverted
 *  from the on-chain limit (no score note yet), else the caller's fallback (fixture while the read
 *  is in flight, weight-derived estimate when nothing is on-chain yet). */
export function displayScore(summary: ReputationSummary | null, fallback: number): number {
  if (summary) {
    // Net of strikes, with the contract's saturating-sub semantics (assert_score computes
    // net = max(0, positive - strikes)).
    if (summary.score !== null) return Math.max(0, summary.score - summary.strikeTotal);
    if (summary.limit > 0) return Math.max(0, scoreFromLimit(summary.limit) - summary.strikeTotal);
  }
  return fallback;
}

/** One composed read of everything the reputation screens show. */
export async function fetchReputationSummary(
  env: Pick<AztecEnv, 'lending' | 'creditAgency'>,
  owner: AztecAddress,
): Promise<ReputationSummary> {
  const [scores, strikes, limit, activeLoans, receipts] = await Promise.all([
    fetchScores(env.creditAgency, owner),
    fetchStrikes(env.creditAgency, owner),
    fetchCreditLimit(env.lending, owner),
    fetchLoanNotes(env.lending, owner),
    fetchRepaymentReceipts(env.lending, owner),
  ]);
  const strikeTotal = strikes.reduce((sum, x) => sum + x.value, 0);

  // Composite score = sum of per-source score notes (today exactly one note exists).
  const score = scores.length > 0 ? scores.reduce((sum, s) => sum + s.score, 0) : null;

  let paymentsMade = 0;
  let paymentsOnTime = 0;
  for (const loan of activeLoans) {
    paymentsMade += loan.paymentsMade;
    if (loan.loanStatus === GOOD_STANDING) paymentsOnTime += loan.paymentsMade;
  }
  for (const r of receipts) {
    const n = receiptPaymentCount(r);
    paymentsMade += n;
    if (r.loanStatus === GOOD_STANDING) paymentsOnTime += n;
  }

  return { score, limit, strikeTotal, strikeCount: strikes.length, paymentsMade, paymentsOnTime };
}
