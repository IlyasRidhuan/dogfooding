import { useResource, type ResourceState } from './resourceCache';
import { fetchActiveLoans } from './loans';
import type { Loan } from './types';
import { useAztec } from '@/aztec/AztecProvider';

/* The borrower's active loans, read from the lending contract and cached last-good across navigation
 * (see resourceCache.ts). Polled at 8s because a loan's standing (late/default) changes from the
 * LENDER side via the public status mirror, so the borrower's views must re-read to surface it.
 *
 * Shared by the dashboard, pay and receipt screens — they read the SAME cache entry, so the loans
 * load once and every screen that uses them renders instantly on revisit (no fixture flash). */
export function useBorrowerLoans(): ResourceState<Loan[]> {
  const { lending, accounts } = useAztec();
  const owner = accounts.borrower.address;
  return useResource<Loan[]>(
    `loans:${owner.toString()}`,
    () => fetchActiveLoans(lending, owner),
    { pollMs: 8_000 },
  );
}
