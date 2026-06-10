//! Module 5 -- ChaCha20 decryption (REAL; wraps the `chacha20` lib).
//!
//! Also exposes the byte<->LE-word converters and the counter-0 keystream block (the Poly1305
//! one-time key) used by module 4. ChaCha20 is its own inverse, so "decrypt" is just keystream XOR
//! with the block counter starting at 1 (block 0 is reserved for the Poly1305 key).

use chacha20::{block, encrypt};
use crate::{MAX_PT_BYTES, MAX_PT_WORDS};

// Read 4 little-endian bytes at offset `o` as a u32.
fn le_word<let M: u32>(b: [u8; M], o: u32) -> u32 {
    (b[o] as u32)
        | ((b[o + 1] as u32) << 8)
        | ((b[o + 2] as u32) << 16)
        | ((b[o + 3] as u32) << 24)
}

fn word_to_le_bytes(x: u32) -> [u8; 4] {
    [
        (x & 0xff) as u8,
        ((x >> 8) & 0xff) as u8,
        ((x >> 16) & 0xff) as u8,
        ((x >> 24) & 0xff) as u8,
    ]
}

pub fn bytes32_to_words(k: [u8; 32]) -> [u32; 8] {
    let mut w: [u32; 8] = [0; 8];
    for i in 0..8 {
        w[i] = le_word(k, 4 * i);
    }
    w
}

pub fn nonce_to_words(n: [u8; 12]) -> [u32; 3] {
    let mut w: [u32; 3] = [0; 3];
    for i in 0..3 {
        w[i] = le_word(n, 4 * i);
    }
    w
}

/// First 64 keystream bytes (block counter 0) -- the Poly1305 one-time key lives in bytes [0..32).
pub fn block0_bytes(key: [u8; 32], nonce: [u8; 12]) -> [u8; 64] {
    let ks = block(bytes32_to_words(key), nonce_to_words(nonce), 0);
    let mut out: [u8; 64] = [0; 64];
    for i in 0..16 {
        let b = word_to_le_bytes(ks[i]);
        for j in 0..4 {
            out[4 * i + j] = b[j];
        }
    }
    out
}

/// ChaCha20 decrypt (== encrypt): XOR the keystream with the ciphertext, counter starting at 1.
pub fn decrypt(key: [u8; 32], nonce: [u8; 12], ct: [u8; MAX_PT_BYTES]) -> [u8; MAX_PT_BYTES] {
    let mut ctw: [u32; MAX_PT_WORDS] = [0; MAX_PT_WORDS];
    for i in 0..MAX_PT_WORDS {
        ctw[i] = le_word(ct, 4 * i);
    }
    let ptw = encrypt(bytes32_to_words(key), nonce_to_words(nonce), 1, ctw);
    let mut pt: [u8; MAX_PT_BYTES] = [0; MAX_PT_BYTES];
    for i in 0..MAX_PT_WORDS {
        let b = word_to_le_bytes(ptw[i]);
        for j in 0..4 {
            pt[4 * i + j] = b[j];
        }
    }
    pt
}

#[test]
fn test_decrypt_is_self_inverse() {
    let key: [u8; 32] = [7; 32];
    let nonce: [u8; 12] = [3; 12];
    let mut ct: [u8; MAX_PT_BYTES] = [0; MAX_PT_BYTES];
    for i in 0..MAX_PT_BYTES {
        ct[i] = (i % 251) as u8;
    }
    let once = decrypt(key, nonce, ct);
    let twice = decrypt(key, nonce, once);
    for i in 0..MAX_PT_BYTES {
        assert(twice[i] == ct[i]); // ChaCha20 is its own inverse
    }
    assert(once[0] != ct[0]); // and the keystream actually changed the bytes
}
