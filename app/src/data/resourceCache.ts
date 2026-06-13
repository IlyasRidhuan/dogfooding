/* Generic reactive "last-good" resource cache (the fix for fixture-data flashing on navigation).
 *
 * The flash came from each screen keeping its read in local `useState(null)`: every mount started
 * empty, rendered a FIXTURE fallback, fired the contract read, then swapped in real data — so the
 * fixture flashed on every navigation, and revisiting a screen threw away what it had already read.
 *
 * This module lifts reads into a module-level store keyed by a string (typically `name:owner`):
 *   - the last successful value SURVIVES unmount, so revisiting a screen renders it instantly
 *     (no skeleton, no flash) while a background refresh runs;
 *   - `status` distinguishes loading from loaded-but-empty, so a screen can show a skeleton while
 *     loading and only fall back to a fixture on a CONFIRMED-empty / failed read — never mid-load.
 *
 * It is a tiny `useSyncExternalStore` store (no dependency): each key holds a snapshot object that is
 * replaced (new reference) only when its state actually changes, so getSnapshot is stable between
 * renders. In-flight promise bookkeeping is kept OUT of the snapshot (a separate map) so it never
 * perturbs the reference identity React diffs on.
 */

import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';

export type ResourceStatus = 'idle' | 'loading' | 'success' | 'error';

export interface ResourceState<T> {
  /** Last successful value; null until the first success. SURVIVES across unmount/remount. */
  data: T | null;
  status: ResourceStatus;
  error: Error | null;
  /** Date.now() of the last success, 0 if never loaded. */
  updatedAt: number;
}

const IDLE: ResourceState<unknown> = { data: null, status: 'idle', error: null, updatedAt: 0 };

const snapshots = new Map<string, ResourceState<unknown>>();
const inFlight = new Map<string, Promise<void>>();
const listeners = new Map<string, Set<() => void>>();

function getSnapshot<T>(key: string): ResourceState<T> {
  return (snapshots.get(key) as ResourceState<T> | undefined) ?? (IDLE as ResourceState<T>);
}

function setSnapshot<T>(key: string, patch: Partial<ResourceState<T>>): void {
  const prev = getSnapshot<T>(key);
  const next: ResourceState<T> = { ...prev, ...patch };
  snapshots.set(key, next as ResourceState<unknown>);
  const ls = listeners.get(key);
  if (ls) for (const l of ls) l();
}

function subscribe(key: string, cb: () => void): () => void {
  let set = listeners.get(key);
  if (!set) {
    set = new Set();
    listeners.set(key, set);
  }
  set.add(cb);
  return () => set!.delete(cb);
}

/**
 * Trigger a refresh of `key` using `fetcher`. De-duplicates concurrent calls: if a fetch is already
 * in flight for this key, the existing promise is returned (so polling can't pile up). The prior
 * `data` is retained while loading — callers keep showing last-good values, not a blank.
 */
export function refreshResource<T>(key: string, fetcher: () => Promise<T>): Promise<void> {
  const existing = inFlight.get(key);
  if (existing) return existing;

  setSnapshot<T>(key, { status: 'loading' });
  const p = (async () => {
    try {
      const data = await fetcher();
      setSnapshot<T>(key, { data, status: 'success', error: null, updatedAt: Date.now() });
    } catch (err) {
      // Keep the last-good `data`; surface the error + status so callers can decide.
      setSnapshot<T>(key, { status: 'error', error: err as Error });
    } finally {
      inFlight.delete(key);
    }
  })();
  inFlight.set(key, p);
  return p;
}

export interface UseResourceOptions {
  /** Poll interval in ms. Omitted = read once on mount (and on key change). */
  pollMs?: number;
}

/**
 * Subscribe a component to a cached resource. Reads the last-good snapshot synchronously (instant on
 * revisit), kicks a refresh on mount / key change, and optionally polls. Pass `key = null` to stand
 * down (e.g. before the owner address is known) — returns the idle state and does nothing.
 */
export function useResource<T>(
  key: string | null,
  fetcher: () => Promise<T>,
  opts: UseResourceOptions = {},
): ResourceState<T> {
  // Keep the latest fetcher without retriggering the effect each render (the fetcher closes over
  // contract handles that are stable per env but get a fresh identity on every render).
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  const sub = useCallback((cb: () => void) => (key ? subscribe(key, cb) : () => {}), [key]);
  const snap = useCallback(
    () => (key ? getSnapshot<T>(key) : (IDLE as ResourceState<T>)),
    [key],
  );
  const state = useSyncExternalStore(sub, snap, snap);

  const { pollMs } = opts;
  useEffect(() => {
    if (!key) return;
    void refreshResource(key, () => fetcherRef.current());
    if (!pollMs) return;
    const t = setInterval(() => void refreshResource(key, () => fetcherRef.current()), pollMs);
    return () => clearInterval(t);
  }, [key, pollMs]);

  return state;
}

/** True while a resource is loading for the FIRST time (no cached data yet) — the cue to show a
 *  skeleton rather than a fixture. Once data has loaded once, a background refresh won't flip this. */
export function isFirstLoad<T>(state: ResourceState<T>): boolean {
  return state.data === null && (state.status === 'loading' || state.status === 'idle');
}
