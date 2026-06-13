//! AUTHORITATIVE shared message-derivation spec for the Schnorr-Grumpkin-Poseidon2 relay attestation.
//!
//! This is the SINGLE source of truth for the byte->field packing + Poseidon2 layout that BOTH the
//! in-circuit verify (attestation.nr / record_layer_tls12.nr) AND the native relay signer
//! (zktls-poc/blind-relay/src/commitment.ts) MUST follow identically. Any drift here breaks the
//! cross-language signature agreement (the relay's signature stops verifying in-circuit).
//!
//! ============================================================================================
//!  EXACT SPEC (mirror this byte-for-byte in TypeScript; see commitment.ts)
//! ============================================================================================
//!
//! Field packing primitives (all over Noir `Field` = BN254 scalar = grumpkin base field):
//!
//!   poseidon2_bytes(bytes[0..len]):  variable-length byte digest -> Field.
//!     Split the bytes into 31-byte chunks (the LAST chunk zero-padded to 31). Each chunk becomes a
//!     Field as a LITTLE-ENDIAN integer: chunk_field = sum_{i} byte[i] * 256^i  (i over the chunk).
//!     Then Poseidon2::hash(chunk_fields, n_chunks). This MATCHES @aztec/foundation `poseidon2HashBytes`
//!     (which builds each 31-byte LE chunk, reverses to BE, Fr.fromBuffer -> same integer) and Noir's
//!     own `poseidon2_hash_bytes`. NOTE: an EMPTY input (len 0) hashes a single all-zero chunk
//!     (n_chunks = 1) -- ct_len is always >= 1 here so this edge is not exercised.
//!
//!   pack_be(bytes[0..L]) for a fixed L <= 31:  small fixed field -> Field, BIG-ENDIAN:
//!     field = sum_{i=0..L} byte[i] * 256^(L-1-i)  ==  ((... (b0)*256 + b1)*256 + ...).
//!     Used for the 13-byte AAD, 8-byte explicit nonce, 16-byte tag (each <= 31 bytes => one field).
//!
//! Per-record commitment (record_layer_tls12::commitment AND relay recordCommitmentTls12Gcm):
//!     ct_digest  = poseidon2_bytes(ciphertext[0..ct_len])           // the "Poseidon2(ciphertext)"
//!     rec_commit = Poseidon2([ pack_be(aad[13]),
//!                              pack_be(explicit_nonce[8]),
//!                              pack_be(tag[16]),
//!                              ct_digest ], 4)
//!   This binds the on-the-wire GCM framing (aad/nonce/tag) the relay saw + a key-independent,
//!   collision-resistant digest of the ciphertext bytes. (Trust model unchanged vs the old
//!   SHA256(aad||nonce||tag||SHA256(ct)); only the hash family changed to Poseidon2.)
//!
//! Signed message Field (attestation::binding_message AND relay bindingMessage):
//!     host_commit = poseidon2_bytes(host[0..MAX_HOST_LEN])          // fixed 64-byte, zero-padded
//!     message     = Poseidon2([ host_commit,
//!                               rec_commit[0], rec_commit[1], ... rec_commit[MAX_RECORDS-1],
//!                               time as Field ], MAX_RECORDS + 2)
//!   (MAX_RECORDS = 8 => 10 inputs: 1 host + 8 record commitments + 1 time.) Unused record slots are
//!   the Field-encoded commitment of an all-zero record (relay zero-pads identically).
//!
//! The relay signs `message` with Schnorr-Grumpkin-Poseidon2 (see SCHNORR_FEASIBILITY.md); the circuit
//! verifies that signature over the SAME `message`.

use crate::{MAX_HOST_LEN, MAX_PT_BYTES, MAX_RECORDS};
use poseidon::poseidon2::Poseidon2;

/// Pack up to 31 bytes (a fixed-length prefix `L` of `b`) into a single Field, BIG-ENDIAN.
/// `field = ((...(b[0])*256 + b[1])*256 + ...) + b[L-1]`. Requires L <= 31.
pub fn pack_be<let N: u32>(b: [u8; N], len: u32) -> Field {
    assert(len <= 31, "pack_be: more than 31 bytes does not fit one field");
    let mut acc: Field = 0;
    for i in 0..N {
        if (i as u32) < len {
            acc = acc * 256 + (b[i] as Field);
        }
    }
    acc
}

/// Variable-length byte digest -> Field, matching @aztec/foundation `poseidon2HashBytes` and Noir's
/// `poseidon2_hash_bytes`: 31-byte LITTLE-ENDIAN chunks, then Poseidon2 over the chunk fields.
/// `MAX` is the buffer capacity; `len` (<= MAX) is the live byte count.
pub fn poseidon2_bytes<let MAX: u32>(bytes: [u8; MAX], len: u32) -> Field {
    // n_chunks = ceil(len / 31); at least 1 (an all-zero chunk for the len==0 edge).
    let n_chunks = if len == 0 { 1 } else { (len + 30) / 31 };
    // Capacity of the chunk-field array is comptime: ceil(MAX/31).
    let cap: u32 = (MAX + 30) / 31;
    let mut fields: [Field; (MAX + 30) / 31] = [0; (MAX + 30) / 31];
    for c in 0..cap {
        let mut acc: Field = 0;
        let mut mul: Field = 1;
        for j in 0..31 {
            let idx = c * 31 + j;
            // little-endian within the chunk; only count live bytes (< len)
            if (idx as u32) < len {
                acc += (bytes[idx] as Field) * mul;
            }
            mul *= 256;
        }
        fields[c] = acc;
    }
    Poseidon2::hash(fields, n_chunks)
}

/// Per-record commitment Field. See module spec.
pub fn record_commitment(
    aad: [u8; 13],
    explicit_nonce: [u8; 8],
    tag: [u8; 16],
    ciphertext: [u8; MAX_PT_BYTES],
    ct_len: u32,
) -> Field {
    let ct_digest = poseidon2_bytes(ciphertext, ct_len);
    Poseidon2::hash(
        [pack_be(aad, 13), pack_be(explicit_nonce, 8), pack_be(tag, 16), ct_digest],
        4,
    )
}

/// The signed message Field. See module spec. `record_commitments` are the per-record Field commitments
/// (zero-padded beyond `n_records` with the all-zero-record commitment the relay also computes).
pub fn binding_message(
    host: [u8; MAX_HOST_LEN],
    record_commitments: [Field; MAX_RECORDS],
    time: u64,
) -> Field {
    let host_commit = poseidon2_bytes(host, MAX_HOST_LEN);
    let mut inputs: [Field; MAX_RECORDS + 2] = [0; MAX_RECORDS + 2];
    inputs[0] = host_commit;
    for r in 0..MAX_RECORDS {
        inputs[1 + r] = record_commitments[r];
    }
    inputs[MAX_RECORDS + 1] = time as Field;
    Poseidon2::hash(inputs, MAX_RECORDS + 2)
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

#[test]
fn test_pack_be_layout() {
    // [0x01, 0x02, 0x03] big-endian = 0x010203 = 66051
    let b: [u8; 4] = [1, 2, 3, 9];
    assert(pack_be(b, 3) == 0x010203);
}

#[test]
fn test_poseidon2_bytes_is_deterministic() {
    let mut b: [u8; 70] = [0; 70];
    for i in 0..70 {
        b[i] = (i + 1) as u8;
    }
    let h1 = poseidon2_bytes(b, 70);
    let h2 = poseidon2_bytes(b, 70);
    assert(h1 == h2);
    // changing a live byte changes the digest
    let mut c = b;
    c[5] = c[5] ^ 1;
    assert(poseidon2_bytes(c, 70) != h1);
}

#[test]
fn test_binding_message_changes_with_time() {
    let host: [u8; MAX_HOST_LEN] = [0x61; MAX_HOST_LEN];
    let recs: [Field; MAX_RECORDS] = [7; MAX_RECORDS];
    let m1 = binding_message(host, recs, 1000);
    let m2 = binding_message(host, recs, 1001);
    assert(m1 != m2);
}
