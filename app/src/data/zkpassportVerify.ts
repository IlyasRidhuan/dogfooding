/* Client-side verification of the ZKPassport personhood proofs.
 *
 * ──────────────────────────────────────────────────────────────────────────────────────────────
 * WHERE DOES VERIFICATION HAPPEN, AND WHAT IS IT FOR? (be honest — this matters for trust)
 *   • PROVING:        on the user's PHONE (the ZKPassport mobile app reads the passport + proves).
 *   • VERIFICATION:   HERE — CLIENT-SIDE, in the user's BROWSER (TypeScript + the ZKPassport bb.js
 *                     4.2.0 wasm). It is NOT a server and NOT an Aztec contract. No backend, and
 *                     NOTHING is recorded on-chain: personhood is a purely client-side gate.
 *   • WHY NOT ON-CHAIN: ZKPassport's proofs are bb 4.2.0 and can't be re-verified by this stack's
 *                     bb 5.0.0 verify_honk_proof (format-incompatible). So there is no personhood
 *                     contract and no nullifier is pushed — see the reputation contract notes.
 *
 * This function checks the proofs are a valid 18+ passport bound to one identity. The caller then
 * compares the DISCLOSED NAME (which the SDK derives from the verified disclose_bytes proof) against
 * the Plaid-disclosed holder name — that name match is the "zkPassport name == Plaid name" cross-
 * check, done in the app (O3GenerateProofs) right before the bank attestation is submitted.
 *
 * TRUST CONSEQUENCE (honest): client-side verification is an honest-user UX gate, NOT a guarantee. A
 * malicious user can skip it entirely. To make it trust-bearing, verify SERVER-SIDE (ZKPassport's
 * client-server pattern) or ON-CHAIN (needs matching bb versions).
 *
 * The two client-side layers:
 *   1. STRUCTURAL: bind the 5 proofs to ONE trusted passport — comm-chain links + the trusted
 *      certificate-registry root + our dapp scope + the 18+ age bound + the two leaves agreeing on
 *      the scoped_nullifier. (Pure field-equality on the public inputs.) The disclosed NAME is left
 *      free here (any name) — it's matched against Plaid in the app, not pinned to a constant.
 *   2. CRYPTOGRAPHIC: verify each proof with bb 4.2.0 (ZKPassport's own bb, the MATCHING version),
 *      supplying our BUNDLED VKs (so we bypass the SDK's hosted-VK fetch that 404s under the
 *      0.15.1↔0.18.0 version skew). This mirrors the SDK's own client-side verify(), minus the fetch.
 *
 * Dev-pinned values (captured from one dev-mode mock passport). PROD: REGISTRY_ROOT = ZKPassport's
 * real registry root; recompute the age param-commitment from caller bytes instead of pinning.
 */

import { getProofData, getNumberOfPublicInputs } from '@zkpassport/utils';
import type { ProofResult } from '@zkpassport/sdk';
// The 4.2.0 bb.js (ZKPassport's own, matching the proofs) — aliased to avoid the app's v5 @aztec/bb.js.
import { Barretenberg, UltraHonkVerifierBackend } from 'zkpassport-bb';
import vkeys from './zkpassport_vkeys.json';

/** Concatenate 0x-hex field strings into the flat 32-byte-per-field buffer bb expects (VK = 115
 *  fields → 3680 bytes; proof body → 32·len bytes). */
function fieldsToBytes(fields: string[]): Uint8Array {
  const out = new Uint8Array(fields.length * 32);
  fields.forEach((f, i) => {
    const hex = (f.startsWith('0x') ? f.slice(2) : f).padStart(64, '0');
    for (let j = 0; j < 32; j++) out[i * 32 + j] = parseInt(hex.slice(j * 2, j * 2 + 2), 16);
  });
  return out;
}

const REGISTRY_ROOT = '0x0230cf7904896615a2fab194d5d0e7115bce9749aaaf61805fea7aaf1c8200c0';
const SERVICE_SCOPE = '0x0049960de5880e8c687434170f6476605b8fe4aeb9a28632c7995cf3ba831d97';
const SERVICE_SUBSCOPE = '0x00f3a38b9b193437442e1f7f0ddd1e947a99f0c5155a342e8b52e421cbb2e014';
// Age bound (18+) param-commitment is pinned (static query). The disclose (name) param-commitment is
// intentionally NOT pinned: the name is free here and matched against the Plaid name in the app.
const AGE_PARAM_COMMIT = '0x2ccd6b1a6a0758a11ad3531939e69db3e11adbe90131cb38b69df90d55887d83';

const VK = vkeys as Record<string, string[]>;
const nameOf = (p: ProofResult): string => (p as { name?: string }).name ?? '';
const proofHex = (p: ProofResult): string => (p as { proof: string }).proof;
const feq = (a: string, b: string): boolean => BigInt(a) === BigInt(b);
const piOf = (p: ProofResult): string[] => getProofData(proofHex(p), getNumberOfPublicInputs(nameOf(p))).publicInputs;
const find = (proofs: ProofResult[], pred: (n: string) => boolean): ProofResult | undefined =>
  proofs.find((p) => pred(nameOf(p)));

export interface DeviceVerifyResult {
  verified: boolean;
  error?: string;
}

/** Layer 1 — structural binding of the 5 proofs to one trusted passport. */
function structuralChecks(proofs: ProofResult[]): { ok: true } | { ok: false; error: string } {
  const dsc = find(proofs, (n) => n.startsWith('sig_check_dsc'));
  const idData = find(proofs, (n) => n.startsWith('sig_check_id_data'));
  const integrity = find(proofs, (n) => n.startsWith('data_check_integrity'));
  const disclose = find(proofs, (n) => n === 'disclose_bytes');
  const age = find(proofs, (n) => n === 'compare_age');
  if (!dsc || !idData || !integrity || !disclose || !age) return { ok: false, error: 'missing one of the 5 proofs' };

  const d = piOf(dsc), i = piOf(idData), g = piOf(integrity), b = piOf(disclose), a = piOf(age);

  if (!feq(d[0], REGISTRY_ROOT)) return { ok: false, error: 'untrusted certificate registry root' };
  if (!feq(i[0], d[1])) return { ok: false, error: 'dsc→id_data comm mismatch' };
  if (!feq(g[0], i[1])) return { ok: false, error: 'id_data→integrity comm mismatch' };
  if (!feq(b[0], g[1]) || !feq(a[0], g[1])) return { ok: false, error: 'leaf↔integrity comm mismatch (different passport)' };
  if (!feq(b[2], SERVICE_SCOPE) || !feq(a[2], SERVICE_SCOPE)) return { ok: false, error: 'wrong service scope' };
  if (!feq(b[3], SERVICE_SUBSCOPE) || !feq(a[3], SERVICE_SUBSCOPE)) return { ok: false, error: 'wrong service subscope' };
  // NOTE: the disclose (name) param-commitment b[4] is deliberately NOT checked — the disclosed name
  // is free and gets matched against the Plaid holder name in the app. Only the age bound is pinned.
  if (!feq(a[4], AGE_PARAM_COMMIT)) return { ok: false, error: 'unexpected age bound' };
  if (!feq(b[6], a[6])) return { ok: false, error: 'scoped_nullifier disagreement across leaves' };

  return { ok: true };
}

// bb 4.2.0 wasm, spun up IN THE BROWSER (a second bb instance alongside the app's v5 one). This is
// the user's own device doing the verification — not a server.
let apiPromise: Promise<Barretenberg> | null = null;
const getApi = (): Promise<Barretenberg> => (apiPromise ??= Barretenberg.new({ threads: 8 }));

/** Layer 2 — verify each of the 5 proofs with bb 4.2.0 + the bundled (matching-version) VKs. */
async function honkVerify(proofs: ProofResult[]): Promise<{ ok: boolean; error?: string }> {
  const verifier = new UltraHonkVerifierBackend(await getApi());
  for (const p of proofs) {
    const name = nameOf(p);
    const vk = VK[name];
    if (!vk) continue; // only the 5 personhood circuits are bundled
    const { publicInputs, proof } = getProofData(proofHex(p), getNumberOfPublicInputs(name));
    const ok = await verifier.verifyProof(
      {
        proof: fieldsToBytes(proof),
        publicInputs,
        verificationKey: fieldsToBytes(vk),
      },
      {}, // default settings = poseidon2 + ZK (noir-recursive), matching ZKPassport's standard proofs
    );
    if (!ok) return { ok: false, error: `${name}: honk proof verification failed` };
  }
  return { ok: true };
}

/** Full client-side verification: structural binding + cryptographic honk verification. On success
 *  the caller compares the SDK-disclosed name against the Plaid holder name (the cross-check). */
export async function verifyOnDevice(proofs: ProofResult[]): Promise<DeviceVerifyResult> {
  const s = structuralChecks(proofs);
  if (!s.ok) return { verified: false, error: s.error };
  try {
    const h = await honkVerify(proofs);
    if (!h.ok) return { verified: false, error: h.error };
  } catch (e) {
    return { verified: false, error: `honk verify (bb 4.2.0) failed to run: ${(e as Error).message}` };
  }
  return { verified: true };
}
