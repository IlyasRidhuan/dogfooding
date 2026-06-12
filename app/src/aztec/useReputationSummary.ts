import { useEffect, useState } from 'react';
import { useAztec } from './AztecProvider';
import { fetchReputationSummary, type ReputationSummary } from '@/data/reputation';

/* The borrower's on-chain reputation figures (score notes, credit limit, payment counts, strikes),
 * shared by the reputation panels + dashboard. Returns null while loading or on read error —
 * callers keep their fixture/estimate fallbacks until it resolves.
 *
 * Polled (not mount-only): the score calculation changes from OUTSIDE the borrower's own actions —
 * a strike is issued when a lender marks one of their loans defaulted, dropping the net score. So
 * the credit-score view must re-read to reflect it without a manual reload. 8s matches the pool
 * screens. */
export function useReputationSummary(): ReputationSummary | null {
  const { accounts, lending, creditAgency } = useAztec();
  const [summary, setSummary] = useState<ReputationSummary | null>(null);

  useEffect(() => {
    let cancelled = false;
    const read = () =>
      fetchReputationSummary({ lending, creditAgency }, accounts.borrower.address)
        .then((s) => {
          if (!cancelled) setSummary(s);
        })
        .catch((e) => {
          console.warn('[reputation] failed to read summary:', (e as Error).message);
        });
    void read();
    const t = setInterval(() => void read(), 8_000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [lending, creditAgency, accounts]);

  return summary;
}
