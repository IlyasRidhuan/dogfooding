/* UNRUGD — typed data model. Matches the schema in the design handoff README. */

import type { LoanStatus } from '@/tokens';

export type { LoanStatus };

export interface Loan {
  id: string;
  // Canonical on-chain loan_id (0x hex) — what the contract's repay() takes. Optional so the seeded
  // fixtures (which have no on-chain note) don't carry one.
  loanIdHex?: string;
  label: string;
  principal: number;
  remaining: number;
  paidAmount: number;
  rate: number;
  termMonths: number;
  monthlyPayment: number;
  paymentsMade: number;
  paymentsTotal: number;
  nextDueDate: string;
  finalPaymentDate: string;
  status: LoanStatus;
  // Total amount repaid over the life of the loan and the interest portion of it (principal + interest
  // = totalOwed). Derived from the amortised schedule; optional so the seeded fixtures don't need them.
  totalOwed?: number;
  totalInterest?: number;
  // The NEXT scheduled payment's split (0 when settled), derived from the amortised schedule — used by
  // the pay/receipt screens. afterNextDueDate is the due date of the payment AFTER the upcoming one.
  nextPaymentPrincipal?: number;
  nextPaymentInterest?: number;
  afterNextDueDate?: string;
  // The MOST RECENT payment's split + scheduled date (payment number `paymentsMade`, 1-based; 0/''
  // when no payments yet). Lets the receipt screen reconstruct the just-made payment from the
  // post-tx note when it has no navigation state (refresh / deep link).
  lastPaymentPrincipal?: number;
  lastPaymentInterest?: number;
  lastDueDate?: string;
  graceRemainingDays?: number;
  overdueAmount?: number;
  overdueMissedDate?: string;
  defaultedOn?: string;
}

/* Navigation state the pay screen hands to the receipt screen. By the time the receipt renders the
 * repay tx has MINED, so a fresh loan read is post-payment (its next-payment fields describe the
 * FOLLOWING payment) — these are the exact figures of the payment JUST MADE, plus the real tx hash
 * from the proving flow. */
export interface PaymentReceiptState {
  amount: number;
  principal: number;
  interest: number;
  /** Due date the payment covered (the pre-payment nextDueDate). */
  dueDate: string;
  /** Pre-payment loan principal — identifies the matching RepaymentReceipt after the final payment. */
  loanPrincipal: number;
  /** When the payment posted (ms epoch, captured as the proving flow completed). */
  postedAtMs: number;
  txHash?: string;
}

export interface Payment {
  id: string;
  loanId: string;
  amount: number;
  principal: number;
  interest: number;
  fee: number;
  postedAt: string;
  txHash: string;
  fromWallet: string;
}

export interface Reputation {
  score: number;
  delta30d: number;
  currentLimit: number;
  currentBestRate: number;
  nextTierThreshold: number;
  nextTierRate: number;
  nextTierLimit: number;
  onTimeCount: number;
  onTimeTotal: number;
  sourcesConnected: number;
  sourcesTotal: number;
}

export type ProofStatus = 'ready' | 'running' | 'upload' | 'waiting';

export interface ProofSource {
  key: string;
  name: string;
  desc: string;
  weight: number;
  status?: ProofStatus;
  detail?: string;
  via?: string;
}

export interface LenderPosition {
  positionValue: number;
  yieldEarned: number;
  netApy: number;
  sharesOwned: number;
  poolOwnershipPct: number;
  costBasis: number;
  avgPurchasePrice: number;
  currentSharePrice: number;
  earned30d: number;
  loansFunded: number;
  defaultRate12mo: number;
}

export interface PoolSizeBand {
  band: string;
  pct: number;
  n: string;
}

export interface Pool {
  size: number;
  sizeLabel: string;
  sharePrice: number;
  netApy: number;
  utilisation: number;
  activeLoans: number;
  defaultRate12mo: number;
  insuranceBuffer: number;
  insuranceBufferPct: number;
  minDeposit: number;
  performanceFeePct: number;
  sizeDistribution: PoolSizeBand[];
}
