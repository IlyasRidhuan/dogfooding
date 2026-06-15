/* ZKPassport integration — query config, name helpers, and a diagnostic capture.
 *
 * The user scans a passport (dev mode = a mock ZKR passport in the ZKPassport mobile app) and the SDK
 * returns the standard (poseidon/noir-recursive) sub-proofs. Personhood is a CLIENT-SIDE gate (no
 * on-chain contract — see data/zkpassportVerify.ts): the proofs are verified in-browser and the
 * disclosed name is matched against the Plaid holder name (disclosedFullName + namesMatch below).
 *
 * `captureResult` is a DIAGNOSTIC dump (console + localStorage) of the result's circuit names,
 * vkeyHashes, and public inputs — handy for inspecting a real dev-mode scan. It is not load-bearing;
 * the modal only reads the proof count from it. Pinned dev values (REGISTRY_ROOT, scope, vk hashes)
 * live in data/zkpassportVerify.ts.
 *
 * NOTE (dev): all mock passports return `uniqueIdentifier = 1`; the canonical disclosed name = "John Smith".
 */

import type { QueryBuilder, QueryBuilderResult, ProofResult, QueryResult } from '@zkpassport/sdk';

/** Nullifier scope — binds the per-person `uniqueIdentifier` to this dapp. */
export const ZKPASSPORT_SCOPE = 'personhood';

/** The disclosed full name (firstname + lastname) from a verified ZKPassport result. The SDK derives
 *  these from the verified disclose_bytes proof, so they're bound to the passport we just verified. */
export function disclosedFullName(result: QueryResult | undefined): string {
  const first = (result?.firstname?.disclose?.result as string | undefined) ?? '';
  const last = (result?.lastname?.disclose?.result as string | undefined) ?? '';
  return `${first} ${last}`.trim();
}

/** Case/whitespace-insensitive name equality — used to match the zkPassport disclosed name against
 *  the Plaid-disclosed holder name (the "zkPassport name == Plaid name" cross-check). Empty ≠ empty. */
export function namesMatch(a: string | undefined, b: string | undefined): boolean {
  const norm = (s?: string) => (s ?? '').trim().replace(/\s+/g, ' ').toUpperCase();
  return norm(a).length > 0 && norm(a) === norm(b);
}

/** The personhood query: age ≥ 18 + disclose first/last name (the name feeds the Plaid cross-bind). */
export function buildPersonhoodQuery(qb: QueryBuilder): QueryBuilderResult {
  return qb.gte('age', 18).disclose('firstname').disclose('lastname').done();
}

/** Public-input arity per circuit (the SDK hardcodes these; mirrors getNumberOfPublicInputs):
 *  disclosure leaves expose 8, the PKI base proofs expose 2. */
function numPublicInputs(name: string): number {
  if (name.startsWith('sig_check_dsc') || name.startsWith('sig_check_id_data') || name.startsWith('data_check_integrity')) {
    return 2;
  }
  return 8; // compare_age / disclose_bytes / bind / sanctions / facematch leaves
}

/** Split a ZKPassport proof string (concatenated 32-byte field hexes, public inputs prepended) into
 *  its public-input fields and the proof body. Mirrors the SDK's getProofData(). */
function splitProof(proofHex: string | undefined, n: number): { publicInputs: string[]; proofLen: number } {
  if (!proofHex) return { publicInputs: [], proofLen: 0 };
  const hex = proofHex.startsWith('0x') ? proofHex.slice(2) : proofHex;
  const fields: string[] = [];
  for (let i = 0; i < n; i++) fields.push('0x' + hex.slice(i * 64, (i + 1) * 64));
  const totalFields = Math.floor(hex.length / 64);
  return { publicInputs: fields, proofLen: Math.max(0, totalFields - n) };
}

/** One captured sub-proof, trimmed to what the contract needs to encode. */
export interface CapturedProof {
  name: string;
  vkeyHash: string | undefined;
  version: string | undefined;
  numPublicInputs: number;
  publicInputs: string[]; // the prepended public-input fields (registry root / comm chain / nullifier …)
  proofFieldLen: number; // proof body length in fields (~492 for ZKPassport's bb 4.2.0 noir-recursive)
  committedInputs: unknown; // human-readable disclosed params (name bytes, age bounds, scope, …)
}

export interface ZkPassportCapture {
  capturedAt: number;
  verified: boolean;
  uniqueIdentifier: string | undefined;
  uniqueIdentifierType: unknown;
  queryResultErrors: unknown;
  proofs: CapturedProof[];
}

const CAPTURE_KEY = 'unrugd.zkpassport.capture.v1';

/** Build the structured capture from an onResult response, log it, and persist it. */
export function captureResult(response: {
  verified: boolean;
  uniqueIdentifier: string | undefined;
  uniqueIdentifierType?: unknown;
  queryResultErrors?: unknown;
  proofs: ProofResult[];
}): ZkPassportCapture {
  const proofs: CapturedProof[] = (response.proofs ?? []).map((p) => {
    const name = (p as { name?: string }).name ?? '(unnamed)';
    const n = numPublicInputs(name);
    const { publicInputs, proofLen } = splitProof((p as { proof?: string }).proof, n);
    return {
      name,
      vkeyHash: (p as { vkeyHash?: string }).vkeyHash,
      version: (p as { version?: string }).version,
      numPublicInputs: n,
      publicInputs,
      proofFieldLen: proofLen,
      committedInputs: (p as { committedInputs?: unknown }).committedInputs,
    };
  });

  const capture: ZkPassportCapture = {
    capturedAt: Date.now(),
    verified: response.verified,
    uniqueIdentifier: response.uniqueIdentifier,
    uniqueIdentifierType: response.uniqueIdentifierType,
    queryResultErrors: response.queryResultErrors,
    proofs,
  };

  // Loud console dump (the values we bake into register_personhood) + persist for copy-out.
  // eslint-disable-next-line no-console
  console.log('[zkpassport] CAPTURE — proofs:', proofs.map((p) => `${p.name} vk=${p.vkeyHash}`));
  // eslint-disable-next-line no-console
  console.log('[zkpassport] CAPTURE (full):', JSON.stringify(capture, null, 2));
  try {
    localStorage.setItem(CAPTURE_KEY, JSON.stringify(capture));
  } catch {
    /* storage unavailable — console dump still has it */
  }
  return capture;
}
