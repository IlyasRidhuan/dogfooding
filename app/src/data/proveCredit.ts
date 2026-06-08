/* In-browser UltraHonk proof of a plaid_credit_check tier circuit, over the attestor witness.
 *
 * Mirrors what `nargo execute` + `bb prove` do, but on-device: ABI-encode the inputs -> execute
 * the circuit to solve the witness (also computes the name_commitment return) -> generate +
 * verify the UltraHonk proof with the `noir-recursive` flavor (what reputation expects).
 *
 * Uses the @aztec-namespaced wasm (matched to the aztec-nargo / bb 4.3.0 the circuits were
 * compiled with). Proving is single-threaded here (cross-origin isolation is off for Plaid Link). */

import { Barretenberg, UltraHonkBackend } from '@aztec/bb.js';
import initAbi, { abiEncode, type Abi } from '@aztec/noir-noirc_abi';
import initAcvm, { executeProgram, compressWitnessStack } from '@aztec/noir-acvm_js';
import type { TierWitness } from '@/data/plaid';

import tier100 from '@/circuits/tier_100.json';
import tier1000 from '@/circuits/tier_1000.json';
import tier10000 from '@/circuits/tier_10000.json';

interface Circuit {
  abi: Abi;
  bytecode: string;
}
const CIRCUITS: Record<number, Circuit> = {
  100: tier100 as unknown as Circuit,
  1000: tier1000 as unknown as Circuit,
  10000: tier10000 as unknown as Circuit,
};

// The acvm/abi wasm modules need a one-time init (they load their wasm via import.meta.url;
// vite serves them un-bundled so that URL resolves). Memoize so we init once.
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

export interface CreditProof {
  tier: number;
  verified: boolean;
  /** [owner_id, min_credit_limit, name_commitment] */
  publicInputs: string[];
  proof: Uint8Array;
  /** VK as 115 field hexes — the Noir UltraHonkVerificationKey the reputation contract verifies. */
  vkFields: string[];
  /** ZK UltraHonk proof as 500 field hexes — the Noir UltraHonkZKProof (public inputs excluded). */
  proofFields: string[];
  /** key_hash: bb-computed hash of the VK. */
  vkHash: string;
}

// Field counts the reputation contract's fixed-size arrays require, from bb_proof_verification
// v4.3.0: ULTRA_VK_LENGTH_IN_FIELDS = 115, RECURSIVE_ZK_PROOF_LENGTH = 492 + 8 = 500.
const VK_FIELD_COUNT = 115;
const ZK_PROOF_FIELD_COUNT = 500;

// Split a field-aligned byte array into 0x-prefixed 32-byte field hexes (UltraHonk proofs are a
// flat list of field elements; for the ZK flavor the public inputs are NOT included here).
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

export async function proveCreditTier(witness: TierWitness): Promise<CreditProof> {
  const circuit = CIRCUITS[witness.tier];
  if (!circuit) throw new Error(`no bundled circuit for tier ${witness.tier}`);
  await ensureWasm();

  // BoundedVec encodes as { storage: [u8; N], len }.
  const inputs = {
    owner_id: witness.owner_id,
    min_credit_limit: witness.min_credit_limit,
    hash: witness.hash,
    signature: witness.signature,
    request_urls: witness.request_urls.map((u) => ({ storage: u.storage, len: u.len })),
    data_hashes: witness.data_hashes,
    contents: witness.contents.map((c) => ({ storage: c.storage, len: c.len })),
  };

  // 1) ABI-encode -> initial witness; 2) execute to solve the full witness; 3) compress for bb.
  const initialWitness = abiEncode(circuit.abi, inputs as never);
  const noForeignCalls = (() => {
    throw new Error('plaid_credit_check has no foreign calls');
  }) as never;
  const witnessStack = await executeProgram(base64ToBytes(circuit.bytecode), initialWitness, noForeignCalls);
  const compressed = compressWitnessStack(witnessStack);

  // 4) Generate + verify the proof (noir-recursive = the flavor reputation.verify_attestation needs).
  const api = await Barretenberg.new();
  const backend = new UltraHonkBackend(circuit.bytecode, api);
  const opts = { verifierTarget: 'noir-recursive' as const };
  const { proof, publicInputs } = await backend.generateProof(compressed, opts);
  const verified = await backend.verifyProof({ proof, publicInputs }, opts);

  // 5) Recursive-verification artifacts the reputation contract consumes: VK as fields + key_hash
  //    (proofAsFields from this helper is unimplemented for UltraHonk, so split the proof bytes
  //    ourselves — the proof is already a flat list of fields, public inputs excluded).
  const { vkAsFields, vkHash } = await backend.generateRecursiveProofArtifacts(
    proof,
    publicInputs.length,
    opts,
  );
  const vkFields = vkAsFields.map((f) => (f.startsWith('0x') ? f : '0x' + f));
  const proofFields = bytesToFieldHexes(proof);
  if (vkFields.length !== VK_FIELD_COUNT)
    console.warn(`[proveCredit] vk has ${vkFields.length} fields, expected ${VK_FIELD_COUNT}`);
  if (proofFields.length !== ZK_PROOF_FIELD_COUNT)
    console.warn(`[proveCredit] proof has ${proofFields.length} fields, expected ${ZK_PROOF_FIELD_COUNT}`);

  return { tier: witness.tier, verified, publicInputs, proof, vkFields, proofFields, vkHash };
}
