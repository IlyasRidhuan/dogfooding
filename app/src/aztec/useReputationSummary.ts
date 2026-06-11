import { useEffect, useState } from 'react';
import { useAztec } from './AztecProvider';
import { fetchReputationSummary, type ReputationSummary } from '@/data/reputation';

/* One mount-time read of the borrower's on-chain reputation figures (score notes, credit limit,
 * payment counts), shared by the reputation panels + dashboard. Returns null while loading or on
 * read error — callers keep their fixture/estimate fallbacks until it resolves. */
export function useReputationSummary(): ReputationSummary | null {
  const { accounts, lending, creditAgency } = useAztec();
  const [summary, setSummary] = useState<ReputationSummary | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchReputationSummary({ lending, creditAgency }, accounts.borrower.address)
      .then((s) => {
        if (!cancelled) setSummary(s);
      })
      .catch((e) => {
        console.warn('[reputation] failed to read summary:', (e as Error).message);
      });
    return () => {
      cancelled = true;
    };
  }, [lending, creditAgency, accounts]);

  return summary;
}
