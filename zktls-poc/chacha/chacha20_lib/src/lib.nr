//! ChaCha20 stream cipher (RFC 8439), optimized for UltraHonk / Barretenberg (bb).
//!
//! Algorithm ported from github.com/SleepingShell/noir-chacha20 (which targeted Noir 0.10.5) to
//! nargo 1.0.0-beta.21. Two changes were needed just to compile: the mod-2^32 adds (Noir 0.10
//! wrapped implicitly; beta.21 overflow-checks `+`) and the shift amount must match the operand
//! bit-width (u32, not u8).
//!
//! OPTIMIZATION (bb-specific): the mod-2^32 add uses `((a as u64) + (b as u64)) as u32` rather than
//! `a.wrapping_add(b)`. `wrapping_add` lowers to a full 32-bit binary decomposition (~31 gates/add);
//! the u64 form cannot overflow, so bb only range-checks the final truncation (~4.4 gates/add, ~7x
//! cheaper). Measured on `aztec-bb` UltraHonk: one block dropped 20,446 -> 12,382 gates (circuit_size,
//! ~39%). The adds dominate; the `(x<<n)|(x>>(32-n))` rotation is already optimal (u64-fold and
//! mixed variants measured equal-or-worse), and u32 `^` already uses bb's lookup tables. All
//! correctness is checked bit-exact against the RFC 8439 test vectors below.

global CONSTANTS: [u32; 4] = [0x61707865, 0x3320646e, 0x79622d32, 0x6b206574];

/// mod-2^32 addition. See the OPTIMIZATION note above for why this beats `wrapping_add`.
fn add32(a: u32, b: u32) -> u32 {
    ((a as u64) + (b as u64)) as u32
}

/// 32-bit left rotation. The two halves occupy disjoint bit ranges, so `|` (a bb lookup) is the
/// cheapest combiner here -- a `wrapping_add` combiner measured worse.
fn rotl(x: u32, n: u32) -> u32 {
    (x << n) | (x >> (32 - n))
}

fn quarter_round(a: &mut u32, b: &mut u32, c: &mut u32, d: &mut u32) {
    *a = add32(*a, *b); *d = rotl(*d ^ *a, 16);
    *c = add32(*c, *d); *b = rotl(*b ^ *c, 12);
    *a = add32(*a, *b); *d = rotl(*d ^ *a, 8);
    *c = add32(*c, *d); *b = rotl(*b ^ *c, 7);
}

/// The ChaCha20 block function: 64 bytes of keystream as 16 little-endian-word values, from a
/// 256-bit `key` (8 words), 96-bit `nonce` (3 words) and 32-bit block `counter` (RFC 8439 2.3).
/// Encryption/decryption is XOR of this keystream with the message (see `encrypt`).
pub fn block(key: [u32; 8], nonce: [u32; 3], counter: u32) -> [u32; 16] {
    let init: [u32; 16] = [
        CONSTANTS[0], CONSTANTS[1], CONSTANTS[2], CONSTANTS[3],
        key[0], key[1], key[2], key[3],
        key[4], key[5], key[6], key[7],
        counter, nonce[0], nonce[1], nonce[2],
    ];

    let mut s0 = init[0]; let mut s1 = init[1]; let mut s2 = init[2]; let mut s3 = init[3];
    let mut s4 = init[4]; let mut s5 = init[5]; let mut s6 = init[6]; let mut s7 = init[7];
    let mut s8 = init[8]; let mut s9 = init[9]; let mut s10 = init[10]; let mut s11 = init[11];
    let mut s12 = init[12]; let mut s13 = init[13]; let mut s14 = init[14]; let mut s15 = init[15];

    // 10 double-rounds (column + diagonal) = 20 rounds.
    for _ in 0..10 {
        quarter_round(&mut s0, &mut s4, &mut s8, &mut s12);
        quarter_round(&mut s1, &mut s5, &mut s9, &mut s13);
        quarter_round(&mut s2, &mut s6, &mut s10, &mut s14);
        quarter_round(&mut s3, &mut s7, &mut s11, &mut s15);
        quarter_round(&mut s0, &mut s5, &mut s10, &mut s15);
        quarter_round(&mut s1, &mut s6, &mut s11, &mut s12);
        quarter_round(&mut s2, &mut s7, &mut s8, &mut s13);
        quarter_round(&mut s3, &mut s4, &mut s9, &mut s14);
    }

    // Add the original input words back in (RFC 8439 2.3 step 3).
    [
        add32(s0, init[0]), add32(s1, init[1]), add32(s2, init[2]), add32(s3, init[3]),
        add32(s4, init[4]), add32(s5, init[5]), add32(s6, init[6]), add32(s7, init[7]),
        add32(s8, init[8]), add32(s9, init[9]), add32(s10, init[10]), add32(s11, init[11]),
        add32(s12, init[12]), add32(s13, init[13]), add32(s14, init[14]), add32(s15, init[15]),
    ]
}

/// Encrypt or decrypt `N` 32-bit words by XORing the keystream (ChaCha20 is its own inverse).
/// `counter` is the block counter for the first block and is incremented per 64-byte block.
/// `N` need not be a multiple of 16; the final partial block uses only as many words as needed.
pub fn encrypt<let N: u32>(
    key: [u32; 8],
    nonce: [u32; 3],
    counter: u32,
    input: [u32; N],
) -> [u32; N] {
    let mut out = input;
    let full_blocks = N / 16;
    for j in 0..full_blocks {
        let ks = block(key, nonce, add32(counter, j as u32));
        for t in 0..16 {
            out[16 * j + t] = input[16 * j + t] ^ ks[t];
        }
    }
    let rem = N % 16;
    if rem != 0 {
        let j = full_blocks;
        let ks = block(key, nonce, add32(counter, j as u32));
        for t in 0..rem {
            out[16 * j + t] = input[16 * j + t] ^ ks[t];
        }
    }
    out
}

// ---------------------------------------------------------------------------------------------
// Tests (RFC 8439 vectors + algebraic properties)
// ---------------------------------------------------------------------------------------------

// RFC 8439 2.3.2 key: bytes 00 01 .. 1f packed little-endian into 8 words.
fn rfc_key() -> [u32; 8] {
    let mut key: [u32; 8] = [0; 8];
    for i in 0..8 {
        let b = 4 * (i as u32);
        key[i] = b | ((b + 1) << 8) | ((b + 2) << 16) | ((b + 3) << 24);
    }
    key
}

#[test]
fn test_block_rfc_8439_2_3_2() {
    let nonce: [u32; 3] = [0x09000000, 0x4a000000, 0x00000000];
    let result = block(rfc_key(), nonce, 1);
    // The 16 keystream words (verified bit-exact against a Python RFC 8439 reference).
    let expected: [u32; 16] = [
        0xe4e7f110, 0x15593bd1, 0x1fdd0f50, 0xc47120a3,
        0xc7f4d1c7, 0x0368c033, 0x9aaa2204, 0x4e6cd4c3,
        0x466482d2, 0x09aa9f07, 0x05d7c214, 0xa2028bd9,
        0xd19c12b5, 0xb94e16de, 0xe883d0cb, 0x4e3c50a2,
    ];
    for i in 0..16 {
        assert(result[i] == expected[i]);
    }
}

#[test]
fn test_encrypt_roundtrip() {
    // ChaCha20 is its own inverse: decrypt(encrypt(m)) == m.
    let nonce: [u32; 3] = [0x09000000, 0x4a000000, 0x00000000];
    let msg: [u32; 20] = [
        0x11111111, 0x22222222, 0x33333333, 0x44444444, 0x55555555,
        0x66666666, 0x77777777, 0x88888888, 0x99999999, 0xaaaaaaaa,
        0xbbbbbbbb, 0xcccccccc, 0xdddddddd, 0xeeeeeeee, 0xffffffff,
        0x01234567, 0x89abcdef, 0xfedcba98, 0x76543210, 0x0f0f0f0f,
    ];
    let ct = encrypt(rfc_key(), nonce, 1, msg);
    let pt = encrypt(rfc_key(), nonce, 1, ct);
    for i in 0..20 {
        assert(pt[i] == msg[i]);
        assert(ct[i] != msg[i]); // keystream is non-zero, so ciphertext differs
    }
}

#[test]
fn test_encrypt_matches_block() {
    // The first block of `encrypt` must equal input XOR block(counter), and the second block must
    // use counter+1 -- this pins the per-block counter increment and the partial-tail handling.
    let nonce: [u32; 3] = [0x09000000, 0x4a000000, 0x00000000];
    let msg: [u32; 18] = [
        1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, // block 0 (counter=7)
        17, 18,                                                 // block 1 tail (counter=8)
    ];
    let ct = encrypt(rfc_key(), nonce, 7, msg);
    let ks0 = block(rfc_key(), nonce, 7);
    let ks1 = block(rfc_key(), nonce, 8);
    for t in 0..16 {
        assert(ct[t] == msg[t] ^ ks0[t]);
    }
    assert(ct[16] == msg[16] ^ ks1[0]);
    assert(ct[17] == msg[17] ^ ks1[1]);
}
