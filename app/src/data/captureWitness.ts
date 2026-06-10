/* Fetch a freshly-captured `zktls_credit_attestation` (TLS1.2/AES-GCM) witness from the backend
 * (`app/server/backend.ts POST /api/plaid/capture`), which makes the authenticated Plaid call
 * tunnelled through the independent key-blind relay. The returned JSON is already in the circuit's
 * ABI input shape (CiphertextWitness), so it drops straight into `proveCiphertextAttestation`.
 * Secrets stay server-side; the browser only ever sees the witness. */

import type { CiphertextWitness } from './proveCiphertext';

/** Display metadata the backend returns alongside the witness, for the UI modal. NEVER includes the
 *  Plaid creds — only the decrypted holder name + limit + the relay-attested host/key. */
export interface CaptureDisplay {
  name?: string;
  limit?: string;
  host?: string;
  relayPubkey?: string;
  relayAlg?: string;
  nRecords?: number;
  time?: number;
}

/** Default backend URL — the ONLY holder of the Plaid creds. */
export const DEFAULT_BACKEND_URL =
  (import.meta.env.VITE_BACKEND_URL as string | undefined) ?? 'http://localhost:8789';

/**
 * POST to the backend `/api/plaid/capture`. The backend makes the authenticated Plaid /identity/get
 * call TUNNELLED through the independent key-blind relay, merges the relay's signed ciphertext
 * commitment into the witness `att`, and returns { witness, display }. Secrets stay server-side. The
 * browser then proves `witness` with `proveCiphertextAttestation`.
 *
 * @param sessionId  optional Plaid Link session handle (else the backend uses its dev access_token)
 * @param backendUrl backend base URL (default VITE_BACKEND_URL or http://localhost:8789)
 */
export async function fetchCapturedWitness(
  sessionId?: string,
  backendUrl: string = DEFAULT_BACKEND_URL,
): Promise<{ witness: CiphertextWitness; display: CaptureDisplay }> {
  const url = `${backendUrl.replace(/\/$/, '')}/api/plaid/capture`;
  let resp: Response;
  try {
    resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sessionId ? { sessionId } : {}),
    });
  } catch (err) {
    throw new Error(
      `backend unreachable at ${url} — is it running? (node app/server/backend.ts) ` +
        `Cause: ${(err as Error).message}`,
    );
  }
  if (!resp.ok) {
    let detail = `HTTP ${resp.status}`;
    try {
      const body = (await resp.json()) as { error?: string };
      if (body?.error) detail = body.error;
    } catch {
      /* ignore non-JSON error bodies */
    }
    throw new Error(`capture failed: ${detail}`);
  }
  const out = (await resp.json()) as { witness: CiphertextWitness; display?: CaptureDisplay };
  if (!out?.witness?.rec || typeof out.witness.rec.ct_len !== 'number') {
    throw new Error('backend returned an unexpected shape (no witness.rec.ct_len)');
  }
  return { witness: out.witness, display: out.display ?? {} };
}
