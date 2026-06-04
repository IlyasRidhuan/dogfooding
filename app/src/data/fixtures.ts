/* UNRUGD — seeded fixtures. Each value matches a figure in the design refs.
 * Treat as immutable snapshots until the real integrations replace them.
 */

import type { Loan, Reputation, Pool, LenderPosition, ProofSource } from './types';

export const WALLET = {
  borrower: '0x71f4…a2c1',
  lender:   '0x9c2e…f0b8',
  balance:  48210,         // USDC
  lenderBalance: 312000,   // USDC
};

export const FEATURED_LOAN: Loan = {
  id: 'L-0182',
  label: 'Studio runway, Q3',
  principal: 12500,
  remaining: 10265,
  paidAmount: 2235,
  rate: 7.2,
  termMonths: 18,
  monthlyPayment: 745.20,
  paymentsMade: 3,
  paymentsTotal: 18,
  nextDueDate: 'Jun 16, 2026',
  finalPaymentDate: 'Nov 16, 2027',
  status: 'on-track',
};

export const LATE_LOAN: Loan = {
  id: 'L-0156',
  label: 'Equipment financing',
  principal: 4800,
  remaining: 4800,
  paidAmount: 0,
  rate: 8.1,
  termMonths: 12,
  monthlyPayment: 412,
  paymentsMade: 4,
  paymentsTotal: 12,
  nextDueDate: 'May 16, 2026',
  finalPaymentDate: 'Apr 16, 2027',
  status: 'late',
  graceRemainingDays: 7,
  overdueAmount: 412,
  overdueMissedDate: 'May 16',
};

export const ALL_LOANS: Loan[] = [
  FEATURED_LOAN,
  LATE_LOAN,
  {
    id: 'L-0094',
    label: 'Bridge to closing',
    principal: 2000,
    remaining: 0,
    paidAmount: 2000,
    rate: 8.8,
    termMonths: 2,
    monthlyPayment: 0,
    paymentsMade: 60,
    paymentsTotal: 60,
    nextDueDate: '',
    finalPaymentDate: 'Mar 2026',
    status: 'paid',
  },
  {
    id: 'L-0042',
    label: 'Cosigner pilot',
    principal: 1200,
    remaining: 1200,
    paidAmount: 0,
    rate: 11.4,
    termMonths: 3,
    monthlyPayment: 0,
    paymentsMade: 0,
    paymentsTotal: 3,
    nextDueDate: '',
    finalPaymentDate: '',
    status: 'default',
    defaultedOn: "Sep '25",
  },
  {
    id: 'L-0021',
    label: "Tuition, spring '26",
    principal: 500,
    remaining: 0,
    paidAmount: 500,
    rate: 6.4,
    termMonths: 6,
    monthlyPayment: 0,
    paymentsMade: 6,
    paymentsTotal: 6,
    nextDueDate: '',
    finalPaymentDate: "Spring '26",
    status: 'paid',
  },
];

export const REPUTATION: Reputation = {
  score: 724,
  delta30d: 18,
  currentLimit: 24_800,
  currentBestRate: 6.9,
  nextTierThreshold: 800,
  nextTierRate: 5.9,
  nextTierLimit: 42_000,
  onTimeCount: 3,
  onTimeTotal: 3,
  sourcesConnected: 6,
  sourcesTotal: 10,
  walletAgeMonths: 4 * 12 + 2,
};

export const POOL: Pool = {
  size: 24_800_000,
  sizeLabel: '$24.8M',
  sharePrice: 1.0634,
  netApy: 7.6,
  utilisation: 78,
  activeLoans: 1284,
  defaultRate12mo: 1.8,
  insuranceBuffer: 640_000,
  insuranceBufferPct: 2.6,
  minDeposit: 100,
  performanceFeePct: 10,
  sizeDistribution: [
    { band: '$500 — $2k',   pct: 18, n: '231 loans' },
    { band: '$2k — $10k',   pct: 34, n: '436 loans' },
    { band: '$10k — $50k',  pct: 32, n: '411 loans' },
    { band: '$50k — $250k', pct: 16, n: '206 loans' },
  ],
};

export const LENDER_POSITION: LenderPosition = {
  positionValue: 248_400,
  yieldEarned: 14_820,
  netApy: 7.6,
  sharesOwned: 233_600,
  poolOwnershipPct: 2.41,
  costBasis: 233_580,
  avgPurchasePrice: 1.0000,
  currentSharePrice: 1.0634,
  earned30d: 1572,
  loansFunded: 42,
  defaultRate12mo: 1.8,
};

/* O3 — the proof-generation table, hi-fi snapshot.
 * Every SOURCES key has an entry here so any combination picked on O2 can
 * render on O3. Identity is always shown (locked-on in O2).
 */
export const PROOF_ROWS: Array<ProofSource & { via: string }> = [
  { key: 'identity', name: 'Identity',          via: 'zkPassport',            status: 'ready',   detail: 'verified · 28s ago',    weight: 5, desc: '' },
  { key: 'credit',   name: 'Credit bureau',     via: 'Plaid · Experian',      status: 'ready',   detail: 'pulled · score 740',    weight: 7, desc: '' },
  { key: 'income',   name: 'Income',            via: 'Payroll PDF',           status: 'upload',  detail: 'last 3 pay stubs',      weight: 6, desc: '' },
  { key: 'bank',     name: 'Bank link',         via: 'Plaid',                 status: 'ready',   detail: '2 accounts, 24mo',      weight: 5, desc: '' },
  { key: 'onchain',  name: 'On-chain history',  via: 'Wallet 0x71f4',         status: 'running', detail: 'computing proof · 73%', weight: 5, desc: '' },
  { key: 'dao',      name: 'DAO membership',    via: 'Snapshot · wallet',     status: 'waiting', detail: 'verifying tenure',      weight: 4, desc: '' },
  { key: 'vouches',  name: 'Social vouches',    via: 'share link · 2 needed', status: 'waiting', detail: '0 of 2 received',       weight: 6, desc: '' },
  { key: 'github',   name: 'Developer history', via: 'zkEmail · github',      status: 'waiting', detail: 'request sent',          weight: 4, desc: '' },
  { key: 'edu',      name: 'Education',         via: 'Diploma upload',        status: 'upload',  detail: 'PDF or scan',           weight: 4, desc: '' },
  { key: 'tax',      name: 'Tax filings',       via: 'IRS transcript',        status: 'upload',  detail: 'most recent return',    weight: 5, desc: '' },
];

/* Quote used by L1/L2/L3 — the canonical numbers from the design. */
export const QUOTE = {
  amount: 12500,
  termMonths: 18,
  cadence: 'Monthly' as 'Daily' | 'Weekly' | 'Monthly',
  rate: 7.2,
  monthly: 745.20,
  totalInterest: 913.60,
  firstPayment: 'Jun 16',
  lastPayment: 'Nov 16, 2027',
  name: 'Studio runway, Q3',
};

export const NEXT_PAYMENT = {
  loanId: 'L-0182',
  loanLabel: 'Studio runway, Q3',
  due: 'Jun 16, 2026',
  amount: 745.20,
  principal: 621.40,
  interest: 123.80,
  fee: 0,
  fromWallet: WALLET.borrower,
  afterRemaining: 9519.80,
  afterPaymentsLeft: 14,
  afterPaymentsTotal: 18,
  afterNextDue: 'Jul 16, 2026',
  afterFinal: 'Nov 16, 2027',
};
