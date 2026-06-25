/* Browser-persisted per-loan data that the chain can't hold.
 *
 * The lending contract's LoanNote is already at the protocol's 8-field packing limit, so anything
 * extra a borrower's UI needs lives in localStorage instead, keyed by the loan's on-chain identity
 * (loan_id = poseidon2([owner_id, loan_count]), present on every LoanNote). This module holds both
 * such stores: the human label a borrower gives a loan, and the history of which installments were
 * paid late (used to colour the progress diamonds). Persisted so they survive reloads, the same way
 * the loans persist on-chain; both only know about actions taken in-app.
 */

/** A tiny localStorage-backed map keyed by a loan's canonical on-chain id (so a padded
 *  `Fr.toString()` and an unpadded hex resolve to the same entry). Returns the low-level
 *  key/read/write helpers; each store below layers its own typed API on top. */
function loanKeyedStore<V>(storageKey: string) {
  const keyOf = (loanId: string | bigint): string => {
    const n = typeof loanId === 'bigint' ? loanId : BigInt(loanId);
    return `0x${n.toString(16)}`;
  };
  const readAll = (): Record<string, V> => {
    try {
      const raw = localStorage.getItem(storageKey);
      return raw ? (JSON.parse(raw) as Record<string, V>) : {};
    } catch {
      return {};
    }
  };
  const writeAll = (map: Record<string, V>): void => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(map));
    } catch {
      /* storage unavailable (private mode / quota) — data just won't persist */
    }
  };
  return { keyOf, readAll, writeAll };
}

// --- Loan labels ---------------------------------------------------------------------------------
const labels = loanKeyedStore<string>('unrugd.loanLabels.v1');

/** Record the label chosen for a freshly-created loan. */
export function setLoanLabel(loanId: string | bigint, label: string): void {
  const map = labels.readAll();
  map[labels.keyOf(loanId)] = label;
  labels.writeAll(map);
}

/** Look up the label for a loan read back from the contract; undefined if none was stored. */
export function getLoanLabel(loanId: string | bigint): string | undefined {
  return labels.readAll()[labels.keyOf(loanId)];
}

/** The whole map (canonical-key -> label), e.g. to label a list of loans in one read. */
export function getAllLoanLabels(): Record<string, string> {
  return labels.readAll();
}

/** Remove a single loan's label (e.g. once a loan is closed/settled). */
export function removeLoanLabel(loanId: string | bigint): void {
  const map = labels.readAll();
  delete map[labels.keyOf(loanId)];
  labels.writeAll(map);
}

// --- Late-payment history ------------------------------------------------------------------------
// Lateness isn't stored on-chain (the note keeps only an aggregate status), so we record — when a
// payment cures a LATE loan (PayScreen) — which installments were paid late, then read it back to
// colour the progress diamonds.
const lates = loanKeyedStore<number[]>('unrugd.latePayments.v1');

/** Record that the installment at `index` (0-based) for this loan was paid late. Idempotent. */
export function markPaymentLate(loanId: string | bigint, index: number): void {
  try {
    const map = lates.readAll();
    const key = lates.keyOf(loanId);
    const list = map[key] ?? [];
    if (!list.includes(index)) {
      map[key] = [...list, index];
      lates.writeAll(map);
    }
  } catch {
    /* unparseable id — nothing to record */
  }
}

/** Indices of installments paid late for this loan; [] if none, or the id is missing/unparseable. */
export function getLatePayments(loanId: string | bigint | undefined | null): number[] {
  if (loanId === undefined || loanId === null || loanId === '') return [];
  try {
    return lates.readAll()[lates.keyOf(loanId)] ?? [];
  } catch {
    return [];
  }
}
