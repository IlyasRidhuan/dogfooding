/* In-browser UltraHonk proof of the `zktls_credit_attestation` circuit (in-ZK AEAD decryption path).
 *
 * The circuit decrypts a TLS 1.2 AES-128-GCM record in-ZK and proves the credit predicate. (Plaid
 * serves TLS 1.2 ECDHE-RSA-AES128-GCM-SHA256.) Public inputs are
 * `[owner_id, min_credit_limit, name_commitment]` with the `noir-recursive` flavor, so it is a
 * drop-in for `reputation.verify_attestation` once its vk_hash is in the tier Merkle.
 *
 * The witness comes from the backend capturer (`app/server/capture_tls12.ts`) via
 * `fetchCapturedWitness`, already in this ABI shape (TLS 1.2 PRF key block -> AES-128-GCM record ->
 * per-record commitment -> the relay's secp256k1 signature over {host, record_commitments, time} ->
 * Finished). The circuit is ~1.03M gates.
 *
 * THREADING: bb.js uses worker threads only when `self.crossOriginIsolated === true` (needs
 * SharedArrayBuffer). The whole app is served with COOP+COEP (see vite.config crossOriginIsolatePlugin),
 * so the main document is isolated and `proveCiphertextInPage` threads in-page with no popup.
 * `proveCiphertextAttestation` is a thin UI-less wrapper kept for the dev-console benchmark. */

import { Barretenberg, UltraHonkBackend } from '@aztec/bb.js';
import initAbi, { abiEncode, type Abi } from '@aztec/noir-noirc_abi';
import initAcvm, { executeProgram, compressWitnessStack } from '@aztec/noir-acvm_js';

import tier100 from '@/circuits/zktls_credit_attestation_100.json';
import tier1000 from '@/circuits/zktls_credit_attestation_1000.json';
import tier10000 from '@/circuits/zktls_credit_attestation_10000.json';

interface Circuit {
  abi: Abi;
  bytecode: string;
}
// Tier-keyed by MIN_CREDIT_LIMIT. Each tier is a distinct circuit (the threshold is pinned in the
// VK), so each has its own vk_hash / tier-tree leaf.
const CIRCUITS: Record<number, Circuit> = {
  100: tier100 as unknown as Circuit,
  1000: tier1000 as unknown as Circuit,
  10000: tier10000 as unknown as Circuit,
};

// Byte arrays encode as number[]; nested fixed arrays ([[u8;32];N]) as number[][]; u64 fields
// (time, seq) as strings; u32 (offsets, ct_len, lens, n_records) as numbers; Field (owner_id) as
// string.
//
// The trust anchor is the relay's secp256k1 signature over { host, record_commitments, time }. `att`
// is the relay attestation; the circuit asserts the host is the pinned Plaid host and that the
// decrypted record's commitment is a member of `record_commitments[0..n_records]`.
//
// Shapes MUST match zktls_credit_attestation/lib structs (RelayAttestation / Handshake (TLS 1.2) /
// AeadRecord) and the witness `app/server/capture_tls12.ts` emits.
export interface CiphertextWitness {
  owner_id: string;
  min_credit_limit: string;
  limit_offset: number;
  name_offset: number;
  att: {
    signature: number[]; // relay secp256k1 signature[64]
    host: number[]; // relay-attested host, zero-padded to MAX_HOST_LEN (64)
    host_len: number;
    record_commitments: number[][]; // [[u8;32]; MAX_RECORDS=8]
    n_records: number;
    time: string;
  };
  // TLS 1.2 handshake: PRF=P_SHA256(master_secret, "key expansion", server_random||client_random)
  // derives the server write key/IV; Finished = PRF(master_secret, "server finished", transcript)[0..12].
  hs: {
    master_secret: number[]; // [48]
    server_random: number[]; // [32]
    client_random: number[]; // [32]
    server_finished: number[]; // [12]
    transcript_hash: number[]; // [32]
  };
  // TLS 1.2 AES-128-GCM record: seq goes in the AAD (not the nonce); nonce = implicit write IV(4) ||
  // explicit_nonce(8). ciphertext is the payload only (no explicit nonce / no tag), zero-padded.
  rec: {
    seq: string;
    aad: number[]; // [13] = seq(8) || type(1) || version(2) || ct_len(2)
    explicit_nonce: number[]; // [8]
    ciphertext: number[]; // [MAX_PT_BYTES], zero-padded beyond ct_len
    ct_len: number;
    tag: number[]; // [16]
  };
}

let wasmReady: Promise<unknown> | null = null;
function ensureWasm(): Promise<unknown> {
  if (!wasmReady) wasmReady = Promise.all([initAbi(), initAcvm()]);
  return wasmReady;
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToFieldHexes(bytes: Uint8Array): string[] {
  if (bytes.length % 32 !== 0) throw new Error(`proof not field-aligned: ${bytes.length} bytes`);
  const out: string[] = [];
  for (let i = 0; i < bytes.length; i += 32) {
    let h = '';
    for (const b of bytes.subarray(i, i + 32)) h += b.toString(16).padStart(2, '0');
    out.push('0x' + h);
  }
  return out;
}

export interface CiphertextProof {
  tier: number;
  verified: boolean;
  /** [owner_id, min_credit_limit, name_commitment] */
  publicInputs: string[];
  proof: Uint8Array;
  vkFields: string[];
  proofFields: string[];
  vkHash: string;
  /** wall-clock timings (ms) for the benchmark */
  timings: { witnessMs: number; proveMs: number; verifyMs: number; totalMs: number };
}

// Field counts the reputation contract's fixed-size arrays require (bb v4.3.0): ULTRA_VK_LENGTH = 115,
// RECURSIVE_ZK_PROOF_LENGTH = 500.
const VK_FIELD_COUNT = 115;
const ZK_PROOF_FIELD_COUNT = 500;

/** Coarse, honest progress stages the prover crosses in order. The ProvingModal subscribes to these
 *  to advance its visible proving steps; the names mirror the stage= log markers below. */
export type ProveStage = 'encode' | 'execute' | 'prove' | 'verify';

/** In-page prover. Runs entirely in this document; bb.js threads iff the document is
 *  cross-origin-isolated (it is, app-wide). `onStage` (optional) fires as each stage begins —
 *  used by the proving UI for live progress. */
export async function proveCiphertextInPage(
  witness: CiphertextWitness,
  tier = 100,
  onStage?: (stage: ProveStage) => void,
): Promise<CiphertextProof> {
  const circuit = CIRCUITS[tier];
  if (!circuit) throw new Error(`no bundled ciphertext circuit for tier ${tier}`);
  await ensureWasm();
  const t0 = performance.now();

  // The fixture is already in the ABI input shape; pass through.
  const inputs = witness as unknown as Record<string, unknown>;

  // Stage markers: a failure inside bb.js surfaces as an opaque wasm trap, so log each stage to
  // localize it. A trap at encode/execute = the witness doesn't satisfy a circuit constraint;
  // a trap at prove = a bb.js issue (e.g. CRS too small if the circuit ever grows past 2^20).
  onStage?.('encode');
  console.log(`[proveCiphertext] tier=${tier} stage=encode (ct_len=${witness.rec.ct_len})`);
  const initialWitness = abiEncode(circuit.abi, inputs as never);
  const noForeignCalls = (() => {
    throw new Error('zktls_credit_attestation has no foreign calls');
  }) as never;
  onStage?.('execute');
  console.log('[proveCiphertext] stage=execute (witness generation — circuit constraints checked here)');
  const witnessStack = await executeProgram(
    base64ToBytes(circuit.bytecode),
    initialWitness,
    noForeignCalls,
  ).catch((e) => {
    console.error('[proveCiphertext] FAILED at stage=execute — the captured witness does not satisfy the circuit:', e);
    throw e;
  });
  const compressed = compressWitnessStack(witnessStack);
  const t1 = performance.now();
  console.log(`[proveCiphertext] stage=execute done in ${Math.round(t1 - t0)}ms — witness satisfies the circuit; starting prove`);

  // bb.js spins up worker threads only when SharedArrayBuffer is available, i.e. the document is
  // cross-origin-isolated. The whole app is isolated (=> hardwareConcurrency threads); if some
  // deploy can't set the headers it's false (=> 1 thread, correct but slower).
  const threads = self.crossOriginIsolated ? navigator.hardwareConcurrency || 4 : 1;
  console.log(`[proveCiphertext] crossOriginIsolated=${self.crossOriginIsolated} threads=${threads}`);
  const api = await Barretenberg.new({ threads });

  // CRS sizing: the two-window partial-decrypt build is 1,031,895 gates — UNDER 2^20 (1,048,576), so it
  // rounds up to a 2^20 subgroup and bb.js's default CRS (getDefaultSrsSize() = 2^20 in the browser) is
  // exactly large enough. If the circuit ever exceeds 2^20 again, add `await api.initSRSChonk(2 ** 21)`.

  const backend = new UltraHonkBackend(circuit.bytecode, api);
  const opts = { verifierTarget: 'noir-recursive' as const };
  // bytecodeLen fingerprints WHICH circuit is loaded, so the log can't go stale: if this number
  // changes, the bundled circuit changed.
  onStage?.('prove');
  console.log(`[proveCiphertext] stage=prove (UltraHonk; bytecodeLen=${circuit.bytecode.length})`);
  const { proof, publicInputs } = await backend.generateProof(compressed, opts).catch((e) => {
    console.error('[proveCiphertext] FAILED at stage=prove (bb.js):', e);
    throw e;
  });
  const t2 = performance.now();
  onStage?.('verify');
  const verified = await backend.verifyProof({ proof, publicInputs }, opts);
  const t3 = performance.now();

  const { vkAsFields, vkHash } = await backend.generateRecursiveProofArtifacts(
    proof,
    publicInputs.length,
    opts,
  );
  const vkFields = vkAsFields.map((f) => (f.startsWith('0x') ? f : '0x' + f));
  const proofFields = bytesToFieldHexes(proof);
  if (vkFields.length !== VK_FIELD_COUNT)
    console.warn(`[proveCiphertext] vk has ${vkFields.length} fields, expected ${VK_FIELD_COUNT}`);
  if (proofFields.length !== ZK_PROOF_FIELD_COUNT)
    console.warn(
      `[proveCiphertext] proof has ${proofFields.length} fields, expected ${ZK_PROOF_FIELD_COUNT}`,
    );

  const timings = {
    witnessMs: Math.round(t1 - t0),
    proveMs: Math.round(t2 - t1),
    verifyMs: Math.round(t3 - t2),
    totalMs: Math.round(t3 - t0),
  };
  console.log(
    `[proveCiphertext] verified=${verified} | witness ${timings.witnessMs}ms · prove ${timings.proveMs}ms · verify ${timings.verifyMs}ms · total ${timings.totalMs}ms`,
  );

  return { tier, verified, publicInputs, proof, vkFields, proofFields, vkHash, timings };
}

/** Pure-prove entry point (STABLE signature) — proves WITHOUT any UI, threaded in-page. Kept for the
 *  dev console benchmark (window.__proveCiphertext) and any caller that just wants a proof. The O3 UI
 *  calls `proveCiphertextInPage` directly inside its ProvingModal flow. */
export async function proveCiphertextAttestation(
  witness: CiphertextWitness,
  tier = 100,
): Promise<CiphertextProof> {
  return proveCiphertextInPage(witness, tier);
}
