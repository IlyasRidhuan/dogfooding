//! Module 4 -- Poly1305 AEAD tag verification (the binding step).
//!
//! Verifying the tag under the one-time key derived from the (attested) traffic key authenticates
//! the ciphertext; combined with deterministic ChaCha20 decryption this forces the plaintext, so
//! the prover cannot lie about the JSON. Implements RFC 8439: ChaCha20-Poly1305 `verify_tag`.
//!
//! Representation: poly1305-donna 5x26-bit limbs (130-bit accumulator) over u64. In the AEAD
//! construction the MAC input `AAD || pad16 || CT || pad16 || lengths` is ALWAYS a multiple of 16,
//! so every Poly1305 block is full (the 2^128 bit is added to all of them) -- there is no
//! partial-block path. For a variable `ct_len` in a fixed-size circuit we process a compile-time
//! number of ciphertext blocks (MAX_CT_BLOCKS) and make padding blocks IDENTITY: `(h + 0) * 1`
//! leaves `h` unchanged, so `[AAD][real CT blocks][identity pad][lengths]` computes exactly the
//! MAC of the genuinely-padded message. AAD is the 5-byte TLS 1.3 record header (always one block).

use crate::MAX_PT_BYTES;
use crate::aead::block0_bytes;

global MASK: u64 = 0x3ffffff; // 2^26 - 1
global TWO26: u64 = 0x4000000; // 2^26
// Ciphertext blocks processed (fixed). Must equal MAX_PT_BYTES / 16.
global MAX_CT_BLOCKS: u32 = 72;

/// One Poly1305 multiply-reduce: (h * r) mod (2^130 - 5) in 5x26-bit limbs.
pub fn modmul(h: [u64; 5], r: [u64; 5]) -> [u64; 5] {
    let s1 = r[1] * 5;
    let s2 = r[2] * 5;
    let s3 = r[3] * 5;
    let s4 = r[4] * 5;

    let d0 = h[0] * r[0] + h[1] * s4 + h[2] * s3 + h[3] * s2 + h[4] * s1;
    let d1 = h[0] * r[1] + h[1] * r[0] + h[2] * s4 + h[3] * s3 + h[4] * s2;
    let d2 = h[0] * r[2] + h[1] * r[1] + h[2] * r[0] + h[3] * s4 + h[4] * s3;
    let d3 = h[0] * r[3] + h[1] * r[2] + h[2] * r[1] + h[3] * r[0] + h[4] * s4;
    let d4 = h[0] * r[4] + h[1] * r[3] + h[2] * r[2] + h[3] * r[1] + h[4] * r[0];

    let mut o: [u64; 5] = [0; 5];
    let mut c: u64 = d0 >> 26;
    o[0] = d0 & MASK;
    let t1 = d1 + c;
    c = t1 >> 26;
    o[1] = t1 & MASK;
    let t2 = d2 + c;
    c = t2 >> 26;
    o[2] = t2 & MASK;
    let t3 = d3 + c;
    c = t3 >> 26;
    o[3] = t3 & MASK;
    let t4 = d4 + c;
    c = t4 >> 26;
    o[4] = t4 & MASK;
    let h0 = o[0] + c * 5;
    let c2 = h0 >> 26;
    o[0] = h0 & MASK;
    o[1] = o[1] + c2;
    o
}

// Read 4 little-endian bytes at offset `o` as a u64.
fn le32<let M: u32>(b: [u8; M], o: u32) -> u64 {
    (b[o] as u64)
        | ((b[o + 1] as u64) << 8)
        | ((b[o + 2] as u64) << 16)
        | ((b[o + 3] as u64) << 24)
}

// 16-byte block (as 4 LE words) -> 5x26-bit limbs, with the AEAD 2^128 ("hibit") bit set.
fn block_limbs(t0: u64, t1: u64, t2: u64, t3: u64) -> [u64; 5] {
    [
        t0 & MASK,
        ((t0 >> 26) | (t1 << 6)) & MASK,
        ((t1 >> 20) | (t2 << 12)) & MASK,
        ((t2 >> 14) | (t3 << 18)) & MASK,
        ((t3 >> 8) & 0xffffff) | 0x1000000, // top 24 bits + 2^128 (bit 24 of limb 4)
    ]
}

fn add5(a: [u64; 5], b: [u64; 5]) -> [u64; 5] {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2], a[3] + b[3], a[4] + b[4]]
}

// Clamp r (RFC 8439 2.5) and convert the 128-bit value to 5x26-bit limbs.
fn r_to_limbs(otk: [u8; 64]) -> [u64; 5] {
    let mut rb: [u8; 16] = [0; 16];
    for i in 0..16 {
        rb[i] = otk[i];
    }
    rb[3] = rb[3] & 15;
    rb[7] = rb[7] & 15;
    rb[11] = rb[11] & 15;
    rb[15] = rb[15] & 15;
    rb[4] = rb[4] & 252;
    rb[8] = rb[8] & 252;
    rb[12] = rb[12] & 252;
    let t0 = le32(rb, 0);
    let t1 = le32(rb, 4);
    let t2 = le32(rb, 8);
    let t3 = le32(rb, 12);
    [
        t0 & MASK,
        ((t0 >> 26) | (t1 << 6)) & MASK,
        ((t1 >> 20) | (t2 << 12)) & MASK,
        ((t2 >> 14) | (t3 << 18)) & MASK,
        (t3 >> 8) & MASK,
    ]
}

// Final reduction + add s + serialize to the 16-byte little-endian tag (poly1305-donna finish).
fn finish(h_in: [u64; 5], s: [u64; 4]) -> [u8; 16] {
    let mut h0 = h_in[0];
    let mut h1 = h_in[1];
    let mut h2 = h_in[2];
    let mut h3 = h_in[3];
    let mut h4 = h_in[4];

    // fully carry h
    let mut c = h1 >> 26;
    h1 = h1 & MASK;
    h2 = h2 + c;
    c = h2 >> 26;
    h2 = h2 & MASK;
    h3 = h3 + c;
    c = h3 >> 26;
    h3 = h3 & MASK;
    h4 = h4 + c;
    c = h4 >> 26;
    h4 = h4 & MASK;
    h0 = h0 + c * 5;
    c = h0 >> 26;
    h0 = h0 & MASK;
    h1 = h1 + c;

    // g = h + 5, then conditionally subtract 2^130 (== select h mod p)
    let mut g0 = h0 + 5;
    let mut cc = g0 >> 26;
    g0 = g0 & MASK;
    let mut g1 = h1 + cc;
    cc = g1 >> 26;
    g1 = g1 & MASK;
    let mut g2 = h2 + cc;
    cc = g2 >> 26;
    g2 = g2 & MASK;
    let mut g3 = h3 + cc;
    cc = g3 >> 26;
    g3 = g3 & MASK;
    let h4c = h4 + cc;
    let no_borrow = h4c >= TWO26; // h >= p  -> use g (= h - p)
    let g4 = if no_borrow { h4c - TWO26 } else { 0 };

    let f0 = if no_borrow { g0 } else { h0 };
    let f1 = if no_borrow { g1 } else { h1 };
    let f2 = if no_borrow { g2 } else { h2 };
    let f3 = if no_borrow { g3 } else { h3 };
    let f4 = if no_borrow { g4 } else { h4 };

    // collapse 26-bit limbs into 4 x 32-bit words (low 128 bits)
    let mut w0 = (f0 | (f1 << 26)) & 0xffffffff;
    let mut w1 = ((f1 >> 6) | (f2 << 20)) & 0xffffffff;
    let mut w2 = ((f2 >> 12) | (f3 << 14)) & 0xffffffff;
    let mut w3 = ((f3 >> 18) | (f4 << 8)) & 0xffffffff;

    // add s with carry
    let mut fc = w0 + s[0];
    w0 = fc & 0xffffffff;
    fc = w1 + s[1] + (fc >> 32);
    w1 = fc & 0xffffffff;
    fc = w2 + s[2] + (fc >> 32);
    w2 = fc & 0xffffffff;
    fc = w3 + s[3] + (fc >> 32);
    w3 = fc & 0xffffffff;

    let words: [u64; 4] = [w0, w1, w2, w3];
    let mut tag: [u8; 16] = [0; 16];
    for i in 0..4 {
        tag[4 * i] = (words[i] & 0xff) as u8;
        tag[4 * i + 1] = ((words[i] >> 8) & 0xff) as u8;
        tag[4 * i + 2] = ((words[i] >> 16) & 0xff) as u8;
        tag[4 * i + 3] = ((words[i] >> 24) & 0xff) as u8;
    }
    tag
}

/// Verify the ChaCha20-Poly1305 tag over (aad, ciphertext[0..ct_len]) under the key derived from
/// `write_key`/`nonce`. `ct` must be zero-padded beyond `ct_len`. Asserts the recomputed tag
/// equals `tag`.
pub fn verify_tag(
    write_key: [u8; 32],
    nonce: [u8; 12],
    aad: [u8; 5],
    ct: [u8; MAX_PT_BYTES],
    ct_len: u32,
    tag: [u8; 16],
) {
    let otk = block0_bytes(write_key, nonce);
    let r = r_to_limbs(otk);
    let s: [u64; 4] = [le32(otk, 16), le32(otk, 20), le32(otk, 24), le32(otk, 28)];
    let one: [u64; 5] = [1, 0, 0, 0, 0];

    let mut h: [u64; 5] = [0; 5];

    // AAD block: the 5-byte record header, zero-padded to 16.
    let mut ab: [u8; 16] = [0; 16];
    for i in 0..5 {
        ab[i] = aad[i];
    }
    h = add5(h, block_limbs(le32(ab, 0), le32(ab, 4), le32(ab, 8), le32(ab, 12)));
    h = modmul(h, r);

    // Ciphertext blocks (fixed count). Real blocks multiply by r; padding blocks are identity.
    for i in 0..MAX_CT_BLOCKS {
        let off = 16 * i;
        let is_real = off < ct_len;
        let n = block_limbs(le32(ct, off), le32(ct, off + 4), le32(ct, off + 8), le32(ct, off + 12));
        let addend = if is_real { n } else { [0, 0, 0, 0, 0] };
        let mult = if is_real { r } else { one };
        h = add5(h, addend);
        h = modmul(h, mult);
    }

    // lengths block: le64(aad_len) || le64(ct_len)
    let mut lb: [u8; 16] = [0; 16];
    let al: u64 = 5;
    let cl = ct_len as u64;
    for i in 0..8 {
        lb[i] = ((al >> ((8 * i) as u64)) & 0xff) as u8;
        lb[8 + i] = ((cl >> ((8 * i) as u64)) & 0xff) as u8;
    }
    h = add5(h, block_limbs(le32(lb, 0), le32(lb, 4), le32(lb, 8), le32(lb, 12)));
    h = modmul(h, r);

    let computed = finish(h, s);
    for i in 0..16 {
        assert(computed[i] == tag[i], "poly1305 tag mismatch");
    }
}

// ---------------------------------------------------------------------------------------------
// Tests (vector from a pure-Python RFC 8439 ChaCha20-Poly1305 reference, 5-byte TLS-style AAD)
// ---------------------------------------------------------------------------------------------

fn vec_key() -> [u8; 32] {
    [
        0x01, 0x08, 0x0f, 0x16, 0x1d, 0x24, 0x2b, 0x32, 0x39, 0x40, 0x47, 0x4e, 0x55, 0x5c, 0x63,
        0x6a, 0x71, 0x78, 0x7f, 0x86, 0x8d, 0x94, 0x9b, 0xa2, 0xa9, 0xb0, 0xb7, 0xbe, 0xc5, 0xcc,
        0xd3, 0xda,
    ]
}
fn vec_nonce() -> [u8; 12] {
    [0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c]
}
fn vec_aad() -> [u8; 5] {
    [0x17, 0x03, 0x03, 0x00, 0x32]
}
fn vec_ct_buf() -> ([u8; MAX_PT_BYTES], u32) {
    let ct50: [u8; 50] = [
        0xed, 0xbb, 0xfc, 0x3e, 0x62, 0x55, 0x2d, 0x19, 0x06, 0x9a, 0xcd, 0x87, 0xfb, 0x5e, 0x76,
        0x4a, 0xb9, 0x13, 0xb9, 0x6d, 0x8b, 0x75, 0x89, 0x21, 0x58, 0x79, 0x70, 0x6b, 0xcb, 0x01,
        0x43, 0x25, 0x5f, 0xa3, 0x33, 0x0f, 0xdd, 0xe1, 0xf2, 0x8d, 0x1a, 0xd4, 0x01, 0xb0, 0xd1,
        0x42, 0xf5, 0x37, 0x1c, 0x01,
    ];
    let mut buf: [u8; MAX_PT_BYTES] = [0; MAX_PT_BYTES];
    for i in 0..50 {
        buf[i] = ct50[i];
    }
    (buf, 50)
}
fn vec_tag() -> [u8; 16] {
    [
        0x50, 0x5b, 0xf2, 0x9f, 0xd5, 0x7c, 0x61, 0x0c, 0x37, 0x62, 0xcc, 0x66, 0x20, 0xa0, 0x06,
        0x46,
    ]
}

#[test]
fn test_verify_tag_rfc8439() {
    let (ct, ct_len) = vec_ct_buf();
    verify_tag(vec_key(), vec_nonce(), vec_aad(), ct, ct_len, vec_tag());
}

#[test(should_fail_with = "poly1305 tag mismatch")]
fn test_verify_tag_rejects_bad_tag() {
    let (ct, ct_len) = vec_ct_buf();
    let mut bad = vec_tag();
    bad[0] = bad[0] ^ 1; // flip one bit
    verify_tag(vec_key(), vec_nonce(), vec_aad(), ct, ct_len, bad);
}

#[test]
fn test_modmul_smoke() {
    let r: [u64; 5] = [0x3ffffff, 0x3ffff03, 0x3ffc0ff, 0x3f03fff, 0x00fffff];
    let h: [u64; 5] = [0x0234567, 0x0abcdef, 0x0011223, 0x0334455, 0x0006677];
    let o = modmul(h, r);
    for i in 0..5 {
        assert(o[i] <= 0x3ffffff);
    }
}
