/* The lender's loan book: every loan's id + public status mirror, WITHOUT the terms.
 *
 * Loan terms are private to the borrower (LoanNote). What the lender can see is exactly the
 * deliberately-public mirror the contract maintains per loan:
 *   - a LoanOpened { loan_id, next_payment_ts } public event emitted once at draw_down (the
 *     loan_status map is not iterable, so the event is how ids are enumerated), and
 *   - the loan_status map read via the get_loan_status view: { next_heartbeat_ts, loan_status },
 *     updated on every repayment / mark_loan_late / mark_default.
 */

import { getPublicEvents } from '@aztec/aztec.js/events';
import { createAztecNodeClient } from '@aztec/aztec.js/node';
import { Fr } from '@aztec/aztec.js/fields';
import type { AztecAddress } from '@aztec/aztec.js/addresses';
import { LendingContract, type LoanOpened } from '@/aztec/artifacts/Lending';
import { AZTEC_NODE_URL } from '@/aztec/config';

// Mirrors the contract's loan-status globals.
export type PublicLoanStatus = 'on-track' | 'closed' | 'late' | 'cured' | 'default' | 'unknown';

/** Mirror of the contract's DEFAULT_GRACE_SECS: a loan must be overdue past its heartbeat by this
 *  long before mark_default is accepted (30 days). */
export const DEFAULT_GRACE_SECS = 30 * 86_400;

/** Mirror of the contract's DISABLE_TIME_CHECKS demo flag: when true, mark_loan_late /
 *  mark_default accept regardless of due time / grace period, so the UI enables the buttons on
 *  status alone. Keep in lockstep with the contract global. */
export const TIME_CHECKS_DISABLED = true;
const STATUS_BY_CODE: Record<number, PublicLoanStatus> = {
  0: 'on-track',
  1: 'closed',
  2: 'late',
  3: 'cured',
  4: 'default',
};

export interface PublicLoan {
  /** Canonical on-chain loan id (0x hex). */
  loanIdHex: string;
  /** Short display id, same derivation the borrower screens use (L-XXXXXX). */
  displayId: string;
  /** Unix seconds of the next payment due; 0 once closed. */
  nextPaymentTs: number;
  status: PublicLoanStatus;
  /** True if a strike was prepared at draw_down (partial_strike_note_commit != 0). Loans drawn
   *  before the strike feature have no armed strike, so mark_default won't fire one. */
  strikeArmed: boolean;
}

let node: ReturnType<typeof createAztecNodeClient> | null = null;
const getNode = () => (node ??= createAztecNodeClient(AZTEC_NODE_URL));

const toBig = (x: unknown): bigint => {
  if (typeof x === 'bigint') return x;
  if (typeof x === 'number') return BigInt(Math.trunc(x));
  const v = x as { toBigInt?: () => bigint };
  if (v && typeof v.toBigInt === 'function') return v.toBigInt();
  return BigInt(String(x));
};
const toHex = (x: unknown): string => `0x${toBig(x).toString(16)}`;

/** True if the DEPLOYED lending contract has the loan-book surface (get_loan_status + LoanOpened).
 *  A cached deployment from before that bytecode emits no events and lacks the view — its book is
 *  empty forever, which is worth telling the user apart from "no loans drawn yet". */
export async function loanBookSupported(lending: LendingContract, from: AztecAddress): Promise<boolean> {
  try {
    await lending.methods.get_loan_status(Fr.ZERO).simulate({ from });
    return true;
  } catch {
    return false;
  }
}

/** Every loan ever opened (ids from LoanOpened events) with its CURRENT public status. */
export async function fetchLoanBook(lending: LendingContract, from: AztecAddress): Promise<PublicLoan[]> {
  const { events, nextCursor } = await getPublicEvents<LoanOpened>(
    getNode(),
    LendingContract.events.LoanOpened,
    { contractAddress: lending.address },
  );
  if (nextCursor) {
    console.warn('loan-book: more LoanOpened pages exist beyond the first — book may be incomplete');
  }
  console.debug(`loan-book: ${events.length} LoanOpened event(s) at ${lending.address.toString()}`);

  // Unique ids in first-seen order (the event fires once per loan, but be defensive).
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const e of events) {
    const idHex = toHex(e.event.loan_id);
    if (!seen.has(idHex)) {
      seen.add(idHex);
      ids.push(idHex);
    }
  }

  // Current mirror per loan: next_heartbeat_ts moves with every repayment, status with
  // late/default/closed transitions — so always read live rather than trusting the event's ts.
  return Promise.all(
    ids.map(async (loanIdHex) => {
      const sim = await lending.methods.get_loan_status(Fr.fromHexString(loanIdHex)).simulate({ from });
      const result = ((sim as { result?: unknown }).result ?? sim) as Record<string, unknown>;
      const code = Number(toBig(result.loan_status ?? 0));
      return {
        loanIdHex,
        displayId: `L-${loanIdHex.slice(-6).toUpperCase()}`,
        nextPaymentTs: Number(toBig(result.next_heartbeat_ts ?? 0)),
        status: STATUS_BY_CODE[code] ?? 'unknown',
        strikeArmed: toBig(result.partial_strike_note_commit ?? 0) !== 0n,
      };
    }),
  );
}
