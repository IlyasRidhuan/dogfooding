//! Module 3 (TLS 1.2 / AES-128-GCM) -- record layer: GCM nonce, AEAD AAD, + commitment tie-in.
//!
//! KEY DIFFERENCES vs the TLS 1.3 / ChaCha record_layer:
//!
//!  - NONCE: TLS 1.2 GCM (RFC 5288) uses an EXPLICIT 8-byte nonce carried ON THE WIRE at the front
//!    of the record fragment. The 12-byte GCM nonce is `implicit_iv(4) || explicit_nonce(8)`, where
//!    implicit_iv = the 4-byte server write IV from the key block (NOT XORed with the sequence
//!    number the way TLS 1.3 derives its per-record nonce).
//!
//!  - AAD: 13 bytes = `seq_num(8) || type(1) || version(2) || plaintext_length(2)` (RFC 5246 6.2.3.3
//!    / RFC 5116). DIFFERENT from TLS 1.3's 5-byte record header AAD. `plaintext_length` is the
//!    length of the *plaintext* (= ciphertext length, since GCM is a stream-style mode), i.e. the
//!    record `length` field MINUS the 8-byte explicit nonce MINUS the 16-byte tag.
//!
//!  - RECORD FRAMING: on the wire the fragment is `explicit_nonce(8) || ciphertext || tag(16)`. The
//!    `AeadRecord.ciphertext`/`ct_len` here are JUST the ciphertext (the relay/capture client strips
//!    the explicit nonce + trailing tag and exposes them separately as `explicit_nonce` / `tag`).
//!
//! Commitment definition: a single Field via Poseidon2 (see `msg_spec.nr`, the authoritative spec the
//! relay also follows):
//!   ct_commitment = Poseidon2([ pack_be(aad13), pack_be(explicit_nonce8), pack_be(tag16),
//!                               poseidon2_bytes(ciphertext[0..ct_len]) ])
//! The inner `poseidon2_bytes(ciphertext)` is the key-independent, collision-resistant ciphertext
//! digest. (Replaced the old SHA256(...||SHA256(ct)) shape; only the hash family changed.)

use crate::MAX_PT_BYTES;
use crate::msg_spec;

pub struct AeadRecord {
    pub seq: u64, // record sequence number (goes into the 13-byte AAD, NOT the nonce in TLS 1.2)
    pub aad: [u8; 13], // TLS 1.2 AEAD AAD: seq(8) || type(1) || version(2) || plaintext_len(2)
    pub explicit_nonce: [u8; 8], // on-the-wire GCM explicit nonce (record nonce_explicit)
    pub ciphertext: [u8; MAX_PT_BYTES], // ciphertext ONLY (no explicit nonce, no tag), zero-padded beyond ct_len
    pub ct_len: u32,
    pub tag: [u8; 16], // GCM authentication tag
}

/// TLS 1.2 GCM nonce (RFC 5288): the 12-byte nonce = implicit server write IV (4 bytes, from the
/// key block) concatenated with the record's explicit nonce (8 bytes, on the wire). Unlike TLS 1.3
/// there is NO sequence-number XOR -- the seq number instead appears in the AAD.
pub fn nonce(write_iv: [u8; 4], explicit_nonce: [u8; 8]) -> [u8; 12] {
    let mut n: [u8; 12] = [0; 12];
    for i in 0..4 {
        n[i] = write_iv[i];
    }
    for i in 0..8 {
        n[4 + i] = explicit_nonce[i];
    }
    n
}

/// Build the 13-byte TLS 1.2 AEAD AAD from its parts. Provided as a helper / cross-check: the witness
/// supplies `rec.aad` directly, and `assert_aad_consistent` checks it lines up with seq / ct_len.
/// AAD = seq_num(8, big-endian) || type(1) || version(2) || plaintext_length(2, big-endian).
pub fn build_aad(seq: u64, content_type: u8, version: [u8; 2], plaintext_len: u16) -> [u8; 13] {
    let mut aad: [u8; 13] = [0; 13];
    for i in 0..8 {
        aad[i] = ((seq >> ((8 * (7 - i)) as u64)) & 0xff) as u8; // big-endian seq
    }
    aad[8] = content_type; // 0x17 = application_data
    aad[9] = version[0]; // 0x03
    aad[10] = version[1]; // 0x03 for TLS 1.2
    aad[11] = ((plaintext_len >> 8) & 0xff) as u8; // big-endian length
    aad[12] = (plaintext_len & 0xff) as u8;
    aad
}

/// Bind the witness-supplied AAD to seq + ct_len so a prover cannot decouple them. The plaintext
/// length in the AAD must equal the real ciphertext length (GCM: |plaintext| == |ciphertext|), and
/// the AAD sequence number must equal `rec.seq`.
/// TODO: also pin content_type==0x17 and version==0x0303 here (or accept them as globals).
pub fn assert_aad_consistent(rec: AeadRecord) {
    let mut seq_from_aad: u64 = 0;
    for i in 0..8 {
        seq_from_aad = (seq_from_aad << 8) | (rec.aad[i] as u64);
    }
    assert(seq_from_aad == rec.seq, "AAD seq_num != record seq");

    let len_from_aad: u32 = ((rec.aad[11] as u32) << 8) | (rec.aad[12] as u32);
    assert(len_from_aad == rec.ct_len, "AAD plaintext_length != ciphertext length");
}

/// Compute the per-record ciphertext commitment Field (the authoritative `msg_spec::record_commitment`
/// shape). Binds the on-the-wire GCM framing (aad/nonce/tag) the relay saw plus a key-independent
/// Poseidon2 digest of the ciphertext bytes. The relay computes the identical Field.
pub fn commitment(rec: AeadRecord) -> Field {
    msg_spec::record_commitment(rec.aad, rec.explicit_nonce, rec.tag, rec.ciphertext, rec.ct_len)
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

#[test]
fn test_nonce_concat() {
    let iv: [u8; 4] = [0xa1, 0xa2, 0xa3, 0xa4];
    let en: [u8; 8] = [1, 2, 3, 4, 5, 6, 7, 8];
    let n = nonce(iv, en);
    assert(n[0] == 0xa1);
    assert(n[3] == 0xa4);
    assert(n[4] == 1);
    assert(n[11] == 8);
}

#[test]
fn test_build_and_check_aad() {
    let aad = build_aad(5, 0x17, [0x03, 0x03], 146);
    // seq big-endian in the low byte
    assert(aad[7] == 5);
    assert(aad[8] == 0x17);
    assert(aad[9] == 0x03);
    assert(aad[10] == 0x03);
    assert(aad[12] == 146);

    let ct: [u8; MAX_PT_BYTES] = [0; MAX_PT_BYTES];
    let rec = AeadRecord {
        seq: 5,
        aad,
        explicit_nonce: [0; 8],
        ciphertext: ct,
        ct_len: 146,
        tag: [0; 16],
    };
    assert_aad_consistent(rec);
}

#[test(should_fail_with = "AAD plaintext_length != ciphertext length")]
fn test_aad_length_mismatch_rejected() {
    let aad = build_aad(5, 0x17, [0x03, 0x03], 100); // claims 100 ...
    let ct: [u8; MAX_PT_BYTES] = [0; MAX_PT_BYTES];
    let rec = AeadRecord {
        seq: 5,
        aad,
        explicit_nonce: [0; 8],
        ciphertext: ct,
        ct_len: 146, // ... but real ct_len is 146
        tag: [0; 16],
    };
    assert_aad_consistent(rec);
}
