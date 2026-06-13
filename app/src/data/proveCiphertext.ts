/* In-browser UltraHonk proof of the `zktls_credit_attestation` circuit (in-ZK AEAD decryption path).
 *
 * The circuit decrypts a TLS 1.2 AES-128-GCM record in-ZK and proves the credit predicate. (Plaid
 * serves TLS 1.2 ECDHE-RSA-AES128-GCM-SHA256.) Public inputs are
 * `[owner_id, min_credit_limit, name_commitment]` with the `noir-recursive` flavor, so it is a
 * drop-in for `reputation.verify_attestation` once its vk_hash is in the tier Merkle.
 *
 * The witness comes from the backend capturer (`app/server/capture_tls12.ts`) via
 * `fetchCapturedWitness`, already in this ABI shape (TLS 1.2 PRF key block -> AES-128-GCM record ->
 * per-record Poseidon2 commitment -> the relay's Schnorr-Grumpkin-Poseidon2 signature over the
 * Poseidon2 message Field {host, record_commitments, time} -> Finished).
 *
 * THREADING: bb.js uses worker threads only when `self.crossOriginIsolated === true` (needs
 * SharedArrayBuffer). The whole app is served with COOP+COEP (see vite.config crossOriginIsolatePlugin),
 * so the main document is isolated and `proveCiphertextInPage` threads in-page with no popup.
 * `proveCiphertextAttestation` is a thin UI-less wrapper kept for the dev-console benchmark. */

import { Barretenberg, UltraHonkBackend, UltraHonkVerifierBackend } from '@aztec/bb.js';
import initAbi, { abiEncode, type Abi } from '@aztec/noir-noirc_abi';
import initAcvm, { executeProgram, compressWitnessStack } from '@aztec/noir-acvm_js';

import { loadVk, saveVk } from './vkCache';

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

// Byte arrays encode as number[]; u64 fields (time, seq) as strings; u32 (offsets, ct_len, lens,
// n_records) as numbers; Field values (owner_id, the Schnorr sig limbs, the record commitments) as
// 0x-hex strings.
//
// The trust anchor is the relay's Schnorr-Grumpkin-Poseidon2 signature over the Poseidon2 message
// Field bindingMessage({ host, record_commitments, time }). `att` is the relay attestation; the
// circuit asserts the host is the pinned Plaid host and that the decrypted record's commitment Field
// is a member of `record_commitments[0..n_records]`.
//
// Shapes MUST match zktls_credit_attestation/lib structs (RelayAttestation / Handshake (TLS 1.2) /
// AeadRecord) and the witness `app/server/capture_tls12.ts` emits.
export interface CiphertextWitness {
  owner_id: string;
  min_credit_limit: string;
  limit_offset: number;
  name_offset: number;
  att: {
    // Schnorr signature (s, e) over the message Field, as the circuit's 128-bit (lo, hi) limbs.
    sig_s_lo: string;
    sig_s_hi: string;
    sig_e_lo: string;
    sig_e_hi: string;
    host: number[]; // relay-attested host, zero-padded to MAX_HOST_LEN (64)
    host_len: number;
    record_commitments: string[]; // [Field; MAX_RECORDS=8] per-record Poseidon2 commitment Fields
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
  /** wall-clock timings (ms) for the benchmark. vkBuildMs is the one-time VK build (0 on cache hit). */
  timings: { witnessMs: number; proveMs: number; vkBuildMs: number; verifyMs: number; totalMs: number };
}

// Field counts the reputation contract's fixed-size arrays require (bb v5): ULTRA_VK_LENGTH = 115,
// RECURSIVE_ZK_PROOF_LENGTH = 458 (450 proof fields + 8).
const VK_FIELD_COUNT = 115;
const ZK_PROOF_FIELD_COUNT = 458;

// bb.js proof settings for the 'noir-recursive' verifierTarget (mirrors getProofSettingsFromOptions).
// Used by the low-level fast-prove path below; must match the option passed everywhere else here.
const NOIR_RECURSIVE_SETTINGS = {
  ipaAccumulation: false,
  oracleHashType: 'poseidon2',
  disableZk: false,
  optimizedSolidityVerifier: false,
} as const;

// Native gzip inflate (the witness is gzipped by compressWitnessStack; bb.js ungzips it internally).
async function gunzip(data: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream('gzip');
  const writer = ds.writable.getWriter();
  void writer.write(new Uint8Array(data)); // fresh ArrayBuffer-backed copy (satisfies BufferSource)
  void writer.close();
  return new Uint8Array(await new Response(ds.readable).arrayBuffer());
}

const u8ToHex = (b: Uint8Array): string => {
  let h = '';
  for (const x of b) h += x.toString(16).padStart(2, '0');
  return '0x' + h;
};

/* FAST PROVE PATH — reaches into bb.js internals on purpose.
 *
 * UltraHonkBackend.generateProof calls the low-level `circuitProve` with an EMPTY verification key
 * ("Empty VK - lower performance"), so the prover re-derives the VK from the ~1M-gate circuit on every
 * proof. Feeding it the PRECOMPUTED (cached) VK skips that re-derivation. There is no public hook to do
 * this, so we call `api.circuitProve` directly with the cached VK + the backend's (private) uncompressed
 * bytecode. This is coupled to bb.js internals (field name, circuitProve shape, settings); a bb.js
 * upgrade may break it, so the caller falls back to the supported generateProof on any error. */
async function proveWithPrecomputedVk(
  api: Barretenberg,
  backend: UltraHonkBackend,
  compressedWitness: Uint8Array,
  vkBytes: Uint8Array,
): Promise<{ proof: Uint8Array; publicInputs: string[] }> {
  const uncompressed = (backend as unknown as { acirUncompressedBytecode: Uint8Array })
    .acirUncompressedBytecode;
  const witness = await gunzip(compressedWitness);
  const lowLevel = api as unknown as {
    circuitProve: (cmd: unknown) => Promise<{ proof: Uint8Array[]; publicInputs: Uint8Array[] }>;
  };
  const { proof, publicInputs } = await lowLevel.circuitProve({
    witness,
    circuit: { name: 'circuit', bytecode: uncompressed, verificationKey: vkBytes },
    settings: NOIR_RECURSIVE_SETTINGS,
  });
  // Flatten the Fr[] proof to bytes and hex-encode the public inputs, exactly as generateProof does.
  const flat = new Uint8Array(proof.length * 32);
  proof.forEach((fr, i) => flat.set(fr, i * 32));
  return { proof: flat, publicInputs: publicInputs.map(u8ToHex) };
}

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
  // CRS sizing: the ~1,031,895-gate circuit rounds up to a 2^20 subgroup and needs a CRS of 2^20
  // (1,048,576) points. v5 bb.js's default `getDefaultSrsSize()` is SMALLER (2^19 = 524288, a mobile-
  // memory heuristic), so the default under-allocates and the prover throws "too many points in
  // MemBn254CrsFactory 524288 vs 1048576". Pin srsSize to 2^20 (Barretenberg.new -> initSRSChonk).
  const api = await Barretenberg.new({ threads, srsSize: 2 ** 20 });

  const backend = new UltraHonkBackend(circuit.bytecode, api);
  const opts = { verifierTarget: 'noir-recursive' as const };
  // bytecodeLen fingerprints WHICH circuit is loaded, so the log can't go stale: if this number
  // changes, the bundled circuit changed.
  // The VK is deterministic per circuit and expensive to derive (commitments to all ~1M circuit
  // polynomials). We cache it in IndexedDB and reuse it for BOTH proving and verifying:
  //  - PROVING: bb.js's generateProof passes an empty VK ("lower performance"), re-deriving it each
  //    time; feeding the cached VK to the low-level prover skips that.
  //  - VERIFYING: UltraHonkVerifierBackend takes the VK directly (no recompute).
  // Loaded BEFORE proving so the prover can use it; on a miss we prove the normal way and cache after.
  const vkKey = `tier${tier}.len${circuit.bytecode.length}`;
  const tVk0 = performance.now();
  let cachedVk = await loadVk(vkKey);
  console.log(
    `[proveCiphertext] VK ${cachedVk ? 'cache HIT' : 'cache MISS'} (lookup ${Math.round(performance.now() - tVk0)}ms)`,
  );

  onStage?.('prove');
  console.log(`[proveCiphertext] stage=prove (UltraHonk; bytecodeLen=${circuit.bytecode.length})`);
  let proof: Uint8Array;
  let publicInputs: string[];
  let provePath: string;
  if (cachedVk) {
    // Fast path: prove with the precomputed VK. Fall back to the supported API if the internal path
    // ever breaks (a bb.js upgrade) — proving must never fail just because the optimization does.
    try {
      ({ proof, publicInputs } = await proveWithPrecomputedVk(api, backend, compressed, cachedVk.bytes));
      provePath = 'precomputed-VK (fast)';
    } catch (e) {
      console.warn('[proveCiphertext] precomputed-VK prove path failed; falling back to generateProof', e);
      ({ proof, publicInputs } = await backend.generateProof(compressed, opts));
      provePath = 'fallback (generateProof)';
    }
  } else {
    // First proof for this circuit: no cached VK yet, so prove the normal (empty-VK) way.
    ({ proof, publicInputs } = await backend.generateProof(compressed, opts).catch((e) => {
      console.error('[proveCiphertext] FAILED at stage=prove (bb.js):', e);
      throw e;
    }));
    provePath = 'first-run (empty VK)';
  }
  const t2 = performance.now();
  console.log(`[proveCiphertext] stage=prove done in ${Math.round(t2 - t1)}ms · path=${provePath}`);

  onStage?.('verify');

  // On a cache miss, build + cache the VK now (one-time). This is verification-key SETUP, not the
  // verify itself, so it's timed separately (vkBuildMs) and not counted in verifyMs. The verify stage
  // covers it for the UI, since on a first run there's no cached VK to verify against yet.
  // generateRecursiveProofArtifacts gives the authoritative vkFields/vkHash the on-chain submission
  // expects; getVerificationKey gives the raw bytes the fast prover + verifier need.
  let vkBuildMs = 0;
  if (!cachedVk) {
    const tc0 = performance.now();
    const bytes = await backend.getVerificationKey(opts);
    const { vkAsFields, vkHash } = await backend.generateRecursiveProofArtifacts(
      proof,
      publicInputs.length,
      opts,
    );
    cachedVk = { bytes, vkFields: vkAsFields, vkHash };
    await saveVk(vkKey, cachedVk);
    vkBuildMs = Math.round(performance.now() - tc0);
    console.log(`[proveCiphertext] built + cached VK in ${vkBuildMs}ms (ONE-TIME; future proofs skip this)`);
  }

  const tVerify0 = performance.now();
  const verified = await new UltraHonkVerifierBackend(api).verifyProof(
    { proof, publicInputs, verificationKey: cachedVk.bytes },
    opts,
  );
  const t3 = performance.now();
  const verifyMs = Math.round(t3 - tVerify0);
  console.log(`[proveCiphertext] stage=verify done in ${verifyMs}ms (precomputed VK)`);

  const vkHash = cachedVk.vkHash;
  const vkFields = cachedVk.vkFields.map((f) => (f.startsWith('0x') ? f : '0x' + f));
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
    vkBuildMs,
    verifyMs,
    totalMs: Math.round(t3 - t0),
  };
  console.log(
    `[proveCiphertext] verified=${verified} | witness ${timings.witnessMs}ms · prove ${timings.proveMs}ms · vk-build ${timings.vkBuildMs}ms (one-time) · verify ${timings.verifyMs}ms · total ${timings.totalMs}ms`,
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
