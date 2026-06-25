/* UNRUGD — typed data model. Matches the schema in the design handoff README. */

import type { LoanStatus } from '@/tokens';

export type { LoanStatus };

export interface Loan {
  id: string;
  /** On-chain loan id (Fr hex), when read from the contract — keys client-side stores (labels,
   *  payment history). Absent on seeded fixtures. */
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
  graceRemainingDays?: number;
  overdueAmount?: number;
  overdueMissedDate?: string;
  defaultedOn?: string;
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
  walletAgeMonths: number;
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
