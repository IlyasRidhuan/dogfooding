// AUTHORITATIVE shared message-derivation spec (TypeScript mirror of the in-circuit
// aes_gcm/zktls_credit_attestation/lib/src/msg_spec.nr). BOTH this file and msg_spec.nr MUST produce
// the identical Field for the same inputs, or the relay's Schnorr signature stops verifying in-circuit.
// The cross-language agreement is pinned by attestation.nr::test_schnorr_cross_language_vector +
// scripts/gen_schnorr_vector_v5.mjs.
//
// See msg_spec.nr for the full prose spec. Summary:
//   pack_be(bytes[0..L<=31]) = sum b[i]*256^(L-1-i)            (one field, big-endian)
//   poseidon2_bytes(bytes)   = Poseidon2 over 31-byte LITTLE-ENDIAN chunks  (= Noir poseidon2_hash_bytes)
//   rec_commit  = Poseidon2([pack_be(aad13), pack_be(nonce8), pack_be(tag16), poseidon2_bytes(ct)])
//   message     = Poseidon2([poseidon2_bytes(host64), rec_commit[0..MAX_RECORDS], time])
//
// Hashing uses bb.js (bb.ts — pinned to the local barretenberg build the circuit is compiled with),
// so there is exactly one Poseidon2 implementation on the signer side.

import { bb, be32, toBig } from "./bb.ts";

// MUST match the circuit globals (lib.nr / attestation.nr).
export const MAX_HOST_LEN = 64;
export const MAX_RECORDS = 8;

/** Poseidon2 over an array of field bigints (canonical-BE field encoding). */
async function poseidon2(fields: bigint[]): Promise<bigint> {
  const api = await bb();
  const r = api.poseidon2Hash({ inputs: fields.map((f) => be32(f)) });
  return toBig(Buffer.from(r.hash));
}

/** Pack up to 31 bytes big-endian into a single field bigint. `field = b[0]*256^(L-1) + ... + b[L-1]`. */
export function packBe(bytes: Buffer | Uint8Array): bigint {
  if (bytes.length > 31) throw new Error("packBe: more than 31 bytes does not fit one field");
  let acc = 0n;
  for (const b of bytes) acc = acc * 256n + BigInt(b);
  return acc;
}

/** Variable-length byte digest -> field bigint: 31-byte LITTLE-ENDIAN chunks, then Poseidon2. Matches
 *  the circuit's `poseidon2_bytes` / Noir `poseidon2_hash_bytes`. */
export async function poseidon2Bytes(bytes: Buffer | Uint8Array): Promise<bigint> {
  const fields: bigint[] = [];
  for (let i = 0; i < bytes.length; i += 31) {
    let acc = 0n;
    let mul = 1n;
    for (let j = 0; j < 31 && i + j < bytes.length; j++) {
      acc += BigInt(bytes[i + j]) * mul;
      mul *= 256n;
    }
    fields.push(acc);
  }
  if (fields.length === 0) fields.push(0n); // len==0 edge: one all-zero chunk (ct_len always >= 1 here)
  return poseidon2(fields);
}

/** Per-record commitment field bigint. `aad` is 13B, `explicitNonce` 8B, `tag` 16B, `ct` the ciphertext. */
export async function recordCommitment(
  aad: Buffer,
  explicitNonce: Buffer,
  tag: Buffer,
  ct: Buffer,
): Promise<bigint> {
  const ctDigest = await poseidon2Bytes(ct);
  return poseidon2([packBe(aad), packBe(explicitNonce), packBe(tag), ctDigest]);
}

/** The signed message field bigint. `recordCommitments` are the per-record field commitments
 *  (zero-padded with EMPTY_RECORD_COMMITMENT beyond n_records, exactly as the circuit witness pads). */
export async function bindingMessage(
  host: Buffer,
  recordCommitments: bigint[],
  time: number | bigint,
): Promise<bigint> {
  if (host.length !== MAX_HOST_LEN) throw new Error(`host buffer must be ${MAX_HOST_LEN} bytes`);
  if (recordCommitments.length !== MAX_RECORDS)
    throw new Error(`recordCommitments must be length ${MAX_RECORDS}`);
  const hostCommit = await poseidon2Bytes(host);
  return poseidon2([hostCommit, ...recordCommitments, BigInt(time)]);
}

/** Unused record slots are padded with field 0 (the circuit pads `record_commitments` with literal 0). */
export const EMPTY_RECORD_COMMITMENT = 0n;
