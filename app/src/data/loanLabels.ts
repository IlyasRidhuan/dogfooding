/* Browser-persisted map: loan id -> human label.
 *
 * The label a borrower gives a loan is NOT stored on-chain — the lending
 * contract's LoanNote is already at the protocol's 8-field packing limit, so there's no room for a
 * label. We keep it here instead, keyed by the loan's on-chain identity
 * (loan_id = poseidon2([owner_id, loan_count]), which is on every LoanNote): the label is written
 * when the loan is created (draw_down) and looked up when the Dashboard lists the borrower's loans.
 *
 * Persisted in localStorage so labels survive reloads, the same way the loans themselves persist
 * on-chain. Values are tiny strings, so localStorage (synchronous) is simpler than IndexedDB here.
 */

const STORAGE_KEY = 'unrugd.loanLabels.v1';

type LabelMap = Record<string, string>;

/** Canonicalize a loan id (Fr hex string, 0x-hex, decimal string, or bigint) to one stable key,
 *  so a padded `Fr.toString()` and an unpadded hex resolve to the same entry. */
function keyOf(loanId: string | bigint): string {
  const n = typeof loanId === 'bigint' ? loanId : BigInt(loanId);
  return `0x${n.toString(16)}`;
}

function readAll(): LabelMap {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as LabelMap) : {};
  } catch {
    return {};
  }
}

function writeAll(map: LabelMap): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    /* storage unavailable (private mode / quota) — labels just won't persist */
  }
}

/** Record the label chosen for a freshly-created loan. */
export function setLoanLabel(loanId: string | bigint, label: string): void {
  const map = readAll();
  map[keyOf(loanId)] = label;
  writeAll(map);
}

/** Look up the label for a loan read back from the contract; undefined if none was stored. */
export function getLoanLabel(loanId: string | bigint): string | undefined {
  return readAll()[keyOf(loanId)];
}

/** The whole map (canonical-key -> label), e.g. to label a list of loans in one read. */
export function getAllLoanLabels(): LabelMap {
  return readAll();
}

/** Remove a single loan's label (e.g. once a loan is closed/settled). */
export function removeLoanLabel(loanId: string | bigint): void {
  const map = readAll();
  delete map[keyOf(loanId)];
  writeAll(map);
}
