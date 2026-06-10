//! Module 3 -- TLS record layer: per-record nonce + commitment tie-in.
//!
//! `nonce` derives the AEAD nonce from the write IV and sequence number. `commitment` computes the
//! per-record ciphertext commitment from the exact record bytes (header/AAD, ciphertext, tag); the
//! glue then asserts that commitment is a member of the relay's attested record set (module 1) --
//! this completes the authenticity chain: relay secp256k1 (module 1) -> record_commitments -> these
//! bytes -> which modules 4/5 then tag-verify and decrypt.
//!
//! Commitment definition (the RELAY computes the same per s2c record it forwards):
//!   ct_commitment = SHA256( aad[5] || tag[16] || SHA256(ciphertext[0..ct_len]) )
//! Hashing the ciphertext separately (sha256_var over the real length) avoids placing the tag at a
//! variable offset, so the outer preimage is a fixed 53 bytes.

use crate::MAX_PT_BYTES;
use sha256::sha256_var;

pub struct AeadRecord {
    pub seq: u64, // record sequence number (for the nonce)
    pub aad: [u8; 5], // TLSCiphertext header (opaque_type || legacy_version || length)
    pub ciphertext: [u8; MAX_PT_BYTES], // zero-padded beyond `ct_len`
    pub ct_len: u32,
    pub tag: [u8; 16], // Poly1305 tag
}

/// TLS 1.3 per-record nonce (RFC 8446 5.3): the 64-bit seq is right-aligned in the 12-byte IV and
/// XORed in (the high 4 IV bytes are untouched).
pub fn nonce(write_iv: [u8; 12], seq: u64) -> [u8; 12] {
    let mut n = write_iv;
    for i in 0..8 {
        let b = ((seq >> ((8 * (7 - i)) as u64)) & 0xff) as u8;
        n[4 + i] = write_iv[4 + i] ^ b;
    }
    n
}

/// Compute the per-record ciphertext commitment SHA256(aad[5] || tag[16] || SHA256(ct[0..ct_len])).
/// The relay computes the SAME value per s2c record; the glue asserts this is one of the relay's
/// attested record commitments (membership), tying the decrypted record to the relay-attested host.
pub fn commitment(rec: AeadRecord) -> [u8; 32] {
    let ct_digest = sha256_var(rec.ciphertext, rec.ct_len);

    // preimage = aad(5) || tag(16) || ct_digest(32) = 53 bytes (fixed positions)
    let mut pre: [u8; 53] = [0; 53];
    for i in 0..5 {
        pre[i] = rec.aad[i];
    }
    for i in 0..16 {
        pre[5 + i] = rec.tag[i];
    }
    for i in 0..32 {
        pre[21 + i] = ct_digest[i];
    }
    sha256_var(pre, 53)
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

fn vec_record() -> AeadRecord {
    let ct50: [u8; 50] = [
        0xed, 0xbb, 0xfc, 0x3e, 0x62, 0x55, 0x2d, 0x19, 0x06, 0x9a, 0xcd, 0x87, 0xfb, 0x5e, 0x76,
        0x4a, 0xb9, 0x13, 0xb9, 0x6d, 0x8b, 0x75, 0x89, 0x21, 0x58, 0x79, 0x70, 0x6b, 0xcb, 0x01,
        0x43, 0x25, 0x5f, 0xa3, 0x33, 0x0f, 0xdd, 0xe1, 0xf2, 0x8d, 0x1a, 0xd4, 0x01, 0xb0, 0xd1,
        0x42, 0xf5, 0x37, 0x1c, 0x01,
    ];
    let mut ct: [u8; MAX_PT_BYTES] = [0; MAX_PT_BYTES];
    for i in 0..50 {
        ct[i] = ct50[i];
    }
    AeadRecord {
        seq: 0,
        aad: [0x17, 0x03, 0x03, 0x00, 0x32],
        ciphertext: ct,
        ct_len: 50,
        tag: [
            0x50, 0x5b, 0xf2, 0x9f, 0xd5, 0x7c, 0x61, 0x0c, 0x37, 0x62, 0xcc, 0x66, 0x20, 0xa0,
            0x06, 0x46,
        ],
    }
}

fn vec_commitment() -> [u8; 32] {
    [
        0xfb, 0x65, 0x62, 0x73, 0xf6, 0xbe, 0xc6, 0x2e, 0x62, 0x91, 0x6b, 0x30, 0xfa, 0x33, 0x1e,
        0xdd, 0x18, 0x01, 0x46, 0x84, 0x2d, 0x41, 0xd9, 0x79, 0xba, 0xe8, 0x67, 0xe5, 0x04, 0xb6,
        0x6f, 0xcd,
    ]
}

#[test]
fn test_nonce_xor() {
    let iv: [u8; 12] = [0xaa; 12];
    // seq = 0x0102 -> XORs into the last two bytes
    let n = nonce(iv, 0x0102);
    for i in 0..10 {
        assert(n[i] == 0xaa);
    }
    assert(n[10] == (0xaa ^ 0x01));
    assert(n[11] == (0xaa ^ 0x02));
}

#[test]
fn test_commitment_ok() {
    let c = commitment(vec_record());
    let exp = vec_commitment();
    for i in 0..32 {
        assert(c[i] == exp[i]);
    }
}

#[test]
fn test_commitment_changes_on_tamper() {
    // Tampering one ciphertext byte changes the commitment (so membership in the relay's set fails).
    let mut rec = vec_record();
    rec.ciphertext[0] = rec.ciphertext[0] ^ 1;
    let c = commitment(rec);
    let exp = vec_commitment();
    let mut equal = true;
    for i in 0..32 {
        if c[i] != exp[i] {
            equal = false;
        }
    }
    assert(!equal, "tampered ciphertext must change the commitment");
}
