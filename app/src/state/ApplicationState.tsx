import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import type { TierWitness } from '@/data/plaid';
import type { CiphertextProof } from '@/data/proveCiphertext';

/* Light-weight in-memory state for the onboarding + application flow.
 * Persists source picks across O2 → O3 → O4 and the loan draft across L1 ↔ L2 → L3.
 */

export const TERM_OPTIONS: readonly number[] = [1, 3, 6, 12, 36];
export const CADENCE_OPTIONS = ['Daily', 'Weekly', 'Monthly'] as const;
export type Cadence = (typeof CADENCE_OPTIONS)[number];

export interface LoanDraft {
  amount: number;       // USDC
  termMonths: number;   // must be one of TERM_OPTIONS
  cadence: Cadence;
  name: string;
}

const DEFAULT_DRAFT: LoanDraft = {
  amount: 12500,
  termMonths: 12,
  cadence: 'Monthly',
  name: '',
};

/* The picked optional sources persist in localStorage (same pattern as data/loanLabels.ts) so the
 * derived reputation displays (score, limit attribution, source counts) survive a reload instead of
 * resetting to the default pick. Stored as an array, hydrated back into a Set. */
const PICKED_STORAGE_KEY = 'unrugd.pickedSources.v1';

function loadPicked(): Set<string> {
  try {
    const raw = localStorage.getItem(PICKED_STORAGE_KEY);
    if (raw) {
      const arr = JSON.parse(raw) as unknown;
      if (Array.isArray(arr)) return new Set(arr.filter((k): k is string => typeof k === 'string'));
    }
  } catch {
    /* storage unavailable / corrupt — fall through to the default */
  }
  return new Set(['bank']);
}

function savePicked(picked: Set<string>): void {
  try {
    localStorage.setItem(PICKED_STORAGE_KEY, JSON.stringify([...picked]));
  } catch {
    /* storage unavailable (private mode / quota) — picks just won't persist */
  }
}

interface ApplicationState {
  pickedOptional: Set<string>;
  togglePicked: (key: string) => void;
  setPicked: (keys: string[]) => void;

  /** Backend session handle for a connected Plaid bank link (null until connected on O3).
   *  The Plaid access_token stays on the backend; this is just the opaque handle. */
  bankSessionId: string | null;
  setBankSessionId: (id: string | null) => void;

  /** Attested credit witness (name, limit, tier + proving inputs), fetched after connect. */
  bankWitness: TierWitness | null;
  setBankWitness: (w: TierWitness | null) => void;

  /** The locally-generated UltraHonk proof for the bank credit tier (null until proven). */
  bankProof: CiphertextProof | null;
  setBankProof: (p: CiphertextProof | null) => void;

  loanDraft: LoanDraft;
  updateLoanDraft: (patch: Partial<LoanDraft>) => void;
}

const ApplicationStateContext = createContext<ApplicationState | null>(null);

export function ApplicationStateProvider({ children }: { children: ReactNode }) {
  const [pickedOptional, setPickedState] = useState<Set<string>>(loadPicked);
  const [bankSessionId, setBankSessionId] = useState<string | null>(null);
  const [bankWitness, setBankWitness] = useState<TierWitness | null>(null);
  const [bankProof, setBankProof] = useState<CiphertextProof | null>(null);
  const [loanDraft, setLoanDraft] = useState<LoanDraft>(DEFAULT_DRAFT);

  const togglePicked = useCallback((key: string) => {
    setPickedState((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      savePicked(next);
      return next;
    });
  }, []);

  const setPicked = useCallback((keys: string[]) => {
    const next = new Set(keys);
    savePicked(next);
    setPickedState(next);
  }, []);

  const updateLoanDraft = useCallback(
    (patch: Partial<LoanDraft>) => setLoanDraft((prev) => ({ ...prev, ...patch })),
    []
  );

  const value = useMemo<ApplicationState>(
    () => ({
      pickedOptional,
      togglePicked,
      setPicked,
      bankSessionId,
      setBankSessionId,
      bankWitness,
      setBankWitness,
      bankProof,
      setBankProof,
      loanDraft,
      updateLoanDraft,
    }),
    [pickedOptional, togglePicked, setPicked, bankSessionId, bankWitness, bankProof, loanDraft, updateLoanDraft]
  );

  return (
    <ApplicationStateContext.Provider value={value}>{children}</ApplicationStateContext.Provider>
  );
}

export function useApplicationState(): ApplicationState {
  const ctx = useContext(ApplicationStateContext);
  if (!ctx) throw new Error('useApplicationState must be used inside ApplicationStateProvider');
  return ctx;
}
