/* IndexedDB persistence for generated proofs.
 *
 * A proof produced on the Generate-proofs screen needs to survive a reload and be retrievable when
 * "Continue when ready" is pressed (which submits it on-chain). React state alone wouldn't survive
 * a refresh, so we stash the submission-ready artifacts here, keyed by an evidence slot ('bank').
 */

const DB_NAME = 'unrugd.proofs';
const STORE = 'proofs';
const VERSION = 1;
const BANK_KEY = 'bank';

/** Everything needed to call reputation.new_attestation for the bank credit proof, minus what's
 *  derivable from the tier tree at submit time (score / leaf index / sibling path / source id). */
export interface BankAttestation {
  /** Tier threshold (100 | 1000 | 10000) — selects the tier-tree entry. */
  tier: number;
  /** [owner_id, min_credit_limit, name_commitment] */
  publicInputs: string[];
  /** UltraHonk VK as field hexes (115). */
  vkFields: string[];
  /** ZK UltraHonk proof as field hexes (500). */
  proofFields: string[];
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

async function put(key: string, value: unknown): Promise<void> {
  const db = await openDB();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('indexedDB write failed'));
    });
  } finally {
    db.close();
  }
}

async function get<T>(key: string): Promise<T | null> {
  const db = await openDB();
  try {
    return await new Promise<T | null>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const r = tx.objectStore(STORE).get(key);
      r.onsuccess = () => resolve((r.result as T) ?? null);
      r.onerror = () => reject(r.error ?? new Error('indexedDB read failed'));
    });
  } finally {
    db.close();
  }
}

export const saveBankAttestation = (a: BankAttestation): Promise<void> => put(BANK_KEY, a);
export const loadBankAttestation = (): Promise<BankAttestation | null> =>
  get<BankAttestation>(BANK_KEY);
