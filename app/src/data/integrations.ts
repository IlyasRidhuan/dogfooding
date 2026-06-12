/* UNRUGD — integration seams.
 *
 * Every external dependency is stubbed behind a typed interface here.
 * The mock implementations resolve immediately with fixture-shaped values
 * so screens can be exercised end-to-end; production wires the real
 * wallet / proof / pool / loan back-ends in place of these.
 *
 * See IMPLEMENTATION_NOTES.md for the contract each seam must satisfy.
 */

import type { Loan, Payment, Pool, LenderPosition, ProofSource } from './types';
import { UNRUGD_RATE } from './quote';
import {
  ALL_LOANS,
  NEXT_PAYMENT,
  POOL,
  LENDER_POSITION,
  PROOF_ROWS,
  WALLET,
} from './fixtures';

/* ---------- Wallet ---------- */

export interface WalletApi {
  connect(): Promise<{ address: string }>;
  signMessage(message: string): Promise<{ signature: string }>;
  signAndSend(tx: { to: string; data: string; value?: bigint }): Promise<{ txHash: string }>;
  getAddress(): string;
  getUsdcBalance(): Promise<number>;
}

export const wallet: WalletApi = {
  // TODO: replace with real wallet adapter (RainbowKit / wagmi / viem).
  async connect() { return { address: WALLET.borrower }; },
  async signMessage() { return { signature: '0xdeadbeef' }; },
  async signAndSend() { return { txHash: '0x4a7b…1de2' }; },
  getAddress() { return WALLET.borrower; },
  async getUsdcBalance() { return WALLET.balance; },
};

/* ---------- Proofs ---------- */

export interface ProofsApi {
  listSources(): Promise<ProofSource[]>;
  generate(key: string): Promise<{ status: 'ready' | 'running' | 'failed'; detail?: string }>;
  upload(key: string, file: File): Promise<{ status: 'ready' | 'failed' }>;
}

export const proofs: ProofsApi = {
  // TODO: replace with real zk-proof pipeline (RISC0 / Noir / SP1 etc.).
  async listSources() { return PROOF_ROWS; },
  async generate() { return { status: 'ready' }; },
  async upload() { return { status: 'ready' }; },
};

/* ---------- Loans (borrower) ---------- */

export interface LoansApi {
  list(): Promise<Loan[]>;
  get(id: string): Promise<Loan | null>;
  quote(args: { amount: number; termMonths: number; cadence: 'Daily' | 'Weekly' | 'Monthly' }): Promise<{
    rate: number;
    perPayment: number;
    totalInterest: number;
  }>;
  sign(loanId: string): Promise<{ txHash: string }>;
  pay(loanId: string): Promise<Payment>;
}

export const loans: LoansApi = {
  // TODO: replace with real loan-book + on-chain disbursal contract.
  async list() { return ALL_LOANS; },
  async get(id) { return ALL_LOANS.find(l => l.id === id) ?? null; },
  async quote({ amount, termMonths, cadence }) {
    // Mock quote — design uses a single rate of 7.2% at 18mo monthly.
    void amount; void termMonths; void cadence;
    return { rate: UNRUGD_RATE, perPayment: NEXT_PAYMENT.amount, totalInterest: 913.60 };
  },
  async sign() { return { txHash: '0x4a7b…1de2' }; },
  async pay(loanId) {
    return {
      id: 'P-' + Date.now(),
      loanId,
      amount: NEXT_PAYMENT.amount,
      principal: NEXT_PAYMENT.principal,
      interest: NEXT_PAYMENT.interest,
      fee: NEXT_PAYMENT.fee,
      postedAt: 'Jun 16, 14:32',
      txHash: '0x4a7b…1de2',
      fromWallet: WALLET.borrower,
    };
  },
};

/* ---------- Pool (lender) ---------- */

export interface PoolApi {
  getPool(): Promise<Pool>;
  getPosition(): Promise<LenderPosition>;
  /** Live NAV — share price feed. Yield accrues here; nothing to claim. */
  getSharePrice(): Promise<number>;
  deposit(usdc: number): Promise<{ shares: number; txHash: string }>;
  withdraw(shares: number): Promise<{ usdc: number; txHash: string }>;
}

export const pool: PoolApi = {
  // TODO: replace with ERC4626-style pool contract reads + signers.
  async getPool() { return POOL; },
  async getPosition() { return LENDER_POSITION; },
  async getSharePrice() { return POOL.sharePrice; },
  async deposit(usdc) {
    return { shares: usdc / POOL.sharePrice, txHash: '0x9c2e…f0b8' };
  },
  async withdraw(shares) {
    return { usdc: shares * POOL.sharePrice, txHash: '0x9c2e…f0b8' };
  },
};
