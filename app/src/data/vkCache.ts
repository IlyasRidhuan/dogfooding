/* IndexedDB cache for UltraHonk verification keys.
 *
 * Verifying an UltraHonk proof is cheap, but bb.js's verify recomputes the verification key from the
 * circuit each call — and that VK derivation commits to all ~1M of the circuit's polynomials (seconds
 * in WASM). The VK is deterministic per circuit, so we compute it ONCE, cache it here, and reuse it
 * (via UltraHonkVerifierBackend, which takes a VK directly) so verification stays in the millisecond
 * range across proofs and page reloads. Keyed by tier + a circuit fingerprint so a circuit change
 * invalidates the entry. */

const DB_NAME = 'unrugd.vkcache';
const STORE = 'vks';
const VERSION = 1;

export interface CachedVk {
  /** Raw VK bytes (fed straight to UltraHonkVerifierBackend.verifyProof). */
  bytes: Uint8Array;
  /** VK as field hexes (the submission `vk` arg), exactly as generateRecursiveProofArtifacts emits. */
  vkFields: string[];
  /** bb-computed VK hash. */
  vkHash: string;
}

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('indexedDB open failed'));
  });
}

/** Load a cached VK, or null on miss / any IndexedDB error (caller falls back to computing it). */
export async function loadVk(key: string): Promise<CachedVk | null> {
  try {
    const db = await openDB();
    try {
      return await new Promise<CachedVk | null>((resolve, reject) => {
        const tx = db.transaction(STORE, 'readonly');
        const r = tx.objectStore(STORE).get(key);
        r.onsuccess = () => resolve((r.result as CachedVk) ?? null);
        r.onerror = () => reject(r.error ?? new Error('indexedDB read failed'));
      });
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

/** Persist a VK. Best-effort: swallows IndexedDB errors (caching is an optimization, not required). */
export async function saveVk(key: string, vk: CachedVk): Promise<void> {
  try {
    const db = await openDB();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).put(vk, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('indexedDB write failed'));
      });
    } finally {
      db.close();
    }
  } catch {
    /* non-fatal: we just recompute the VK next time */
  }
}
