import { useAztec } from './AztecProvider';
import { fetchReputationSummary, type ReputationSummary } from '@/data/reputation';
import { useResource, type ResourceState } from '@/data/resourceCache';

/* The borrower's on-chain reputation figures (score notes, credit limit, payment counts, strikes),
 * shared by the reputation panels + dashboard. Now backed by the last-good resource cache
 * (resourceCache.ts): the value SURVIVES navigation, so revisiting a reputation panel renders the
 * real score instantly instead of flashing the fixture, and `status` lets callers show a skeleton
 * while the FIRST read is in flight rather than a fixture.
 *
 * Returns the full ResourceState<ReputationSummary>: callers that only need the value destructure
 * `{ data }`; callers that want a loading state also read `status` / use isFirstLoad().
 *
 * Polled (not mount-only): the score changes from OUTSIDE the borrower's own actions — a strike is
 * issued when a lender marks one of their loans defaulted, dropping the net score — so the panels
 * must re-read to reflect it without a manual reload. 8s matches the pool screens. */
export function useReputationSummary(): ResourceState<ReputationSummary> {
  const { accounts, lending, creditAgency } = useAztec();
  const owner = accounts.borrower.address;
  return useResource<ReputationSummary>(
    `reputation:${owner.toString()}`,
    () => fetchReputationSummary({ lending, creditAgency }, owner),
    { pollMs: 8_000 },
  );
}
