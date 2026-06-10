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
  const [pickedOptional, setPickedState] = useState<Set<string>>(() => new Set(['bank']));
  const [bankSessionId, setBankSessionId] = useState<string | null>(null);
  const [bankWitness, setBankWitness] = useState<TierWitness | null>(null);
  const [bankProof, setBankProof] = useState<CiphertextProof | null>(null);
  const [loanDraft, setLoanDraft] = useState<LoanDraft>(DEFAULT_DRAFT);

  const togglePicked = useCallback((key: string) => {
    setPickedState((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const setPicked = useCallback((keys: string[]) => setPickedState(new Set(keys)), []);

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
