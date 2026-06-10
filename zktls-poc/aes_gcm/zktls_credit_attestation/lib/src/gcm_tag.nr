//! GCM authentication-tag verification (the binding step) for TLS 1.2 / AES-128-GCM.
//!
//! Verifying the GCM tag under the (attested) traffic key authenticates the ciphertext; combined
//! with deterministic AES-CTR decryption this forces the plaintext, so the prover cannot lie about
//! the JSON.
//!
//! GCM tag (NIST SP 800-38D):
//!   H  = AES_K(0^128)                              -- the GHASH subkey (encrypt the all-zero block)
//!   J0 = nonce(12) || 0x00000001                   -- the pre-counter block (96-bit nonce case)
//!   S  = GHASH(H, AAD || pad || C || pad || [len64(AAD) || len64(C)])
//!        where each component is zero-padded up to a 16-byte boundary, lengths are in BITS, 64-bit
//!        big-endian, packed into one final block (len64(AAD) high, len64(C) low).
//!   T  = S XOR AES_K(J0)                           -- the tag
//! Verify T == rec.tag.
//!
//! GHASH input block layout for TLS 1.2 (RFC 5288 AAD = 13 bytes):
//!   block 0            : AAD (13 bytes) zero-padded to 16
//!   blocks 1..=nC      : ciphertext, 16 bytes each, last one zero-padded
//!   final block        : len64(AAD_bits=13*8=104) || len64(C_bits = ct_len*8)
//! We assemble a fixed-size `[[u8;16]; MAX_GHASH_BLOCKS]` and pass the real block count to
//! `ghash(h, blocks, n_blocks)`; trailing blocks are ignored by the `n_blocks` bound.
//!
//! Uses the shared `aes128` lib (for H and AES_K(J0)) and the shared `ghash` lib (for GHASH).

use aes128::{block_encrypt_with_round_keys, expand_key};
use ghash::ghash;
use crate::MAX_PT_BYTES;

// 1 AAD block + ciphertext blocks (MAX_PT_BYTES/16) + 1 lengths block.
global MAX_CT_BLOCKS: u32 = 158; // MAX_PT_BYTES / 16
pub global MAX_GHASH_BLOCKS: u32 = 160; // 1 + MAX_CT_BLOCKS + 1
global AAD_LEN: u32 = 13;

fn ctr_block(nonce: [u8; 12], counter: u32) -> [u8; 16] {
    let mut b: [u8; 16] = [0; 16];
    for i in 0..12 {
        b[i] = nonce[i];
    }
    b[12] = ((counter >> 24) & 0xff) as u8;
    b[13] = ((counter >> 16) & 0xff) as u8;
    b[14] = ((counter >> 8) & 0xff) as u8;
    b[15] = (counter & 0xff) as u8;
    b
}

/// Assemble the GHASH input blocks for AAD(13) || C(ct_len) with GCM padding + the lengths block,
/// returning (blocks, n_blocks). Real ciphertext bytes go in; bytes >= ct_len are left zero (GCM's
/// zero padding). The lengths block is placed immediately after the last ciphertext block.
fn ghash_blocks(
    aad: [u8; AAD_LEN],
    ct: [u8; MAX_PT_BYTES],
    ct_len: u32,
) -> ([[u8; 16]; MAX_GHASH_BLOCKS], u32) {
    let mut blocks: [[u8; 16]; MAX_GHASH_BLOCKS] = [[0; 16]; MAX_GHASH_BLOCKS];

    // block 0: AAD zero-padded to 16
    for i in 0..AAD_LEN {
        blocks[0][i] = aad[i];
    }

    // number of ciphertext blocks = ceil(ct_len / 16); the lengths block sits right after them.
    let n_ct_blocks = (ct_len + 15) / 16;
    let len_idx = 1 + n_ct_blocks;

    // lengths block CONTENT, position-independent: len64(AAD bits) || len64(C bits), big-endian.
    let aad_bits: u64 = (AAD_LEN as u64) * 8;
    let ct_bits: u64 = (ct_len as u64) * 8;
    let mut len_block: [u8; 16] = [0; 16];
    for i in 0..8 {
        len_block[i] = ((aad_bits >> ((8 * (7 - i)) as u64)) & 0xff) as u8;
        len_block[8 + i] = ((ct_bits >> ((8 * (7 - i)) as u64)) & 0xff) as u8;
    }

    // Assemble ct blocks + the lengths block with STATIC indices ONLY. The lengths block lands at a
    // runtime position (len_idx), but instead of a dynamic `blocks[len_idx]=...` write (which bb
    // lowers to an ~O(N) gadget per write -> the ~4.8M-gate pathology), we walk every comptime block
    // index `m` and use a per-byte runtime MUX to pick the lengths block (when m == len_idx) over the
    // ciphertext byte. Bytes past ct_len are zero (GCM zero-pads the final ct block). `safe` clamps
    // the comptime ct index so the unread branch never forms an out-of-bounds literal (m can reach
    // MAX_GHASH_BLOCKS-1, one past the last real ct slot, when the message fills MAX_CT_BLOCKS).
    for m in 1..MAX_GHASH_BLOCKS {
        let is_len = (m as u32) == len_idx;
        for j in 0..16 {
            let idx = 16 * (m - 1) + j; // comptime
            let safe = if idx < MAX_PT_BYTES { idx } else { 0 }; // comptime -> valid index
            let ct_byte = if idx < ct_len { ct[safe] } else { 0 };
            blocks[m][j] = if is_len { len_block[j] } else { ct_byte };
        }
    }

    let n_blocks = 1 + n_ct_blocks + 1; // AAD + ct blocks + lengths
    (blocks, n_blocks)
}

/// Verify the AES-128-GCM tag over (aad, ciphertext[0..ct_len]) under `write_key`/`nonce`. Asserts
/// the recomputed tag equals `tag`. `ct` must be zero-padded beyond `ct_len`.
pub fn verify_tag(
    write_key: [u8; 16],
    nonce: [u8; 12],
    aad: [u8; AAD_LEN],
    ct: [u8; MAX_PT_BYTES],
    ct_len: u32,
    tag: [u8; 16],
) {
    let rk = expand_key(write_key);

    // H = AES_K(0^128)
    let h = block_encrypt_with_round_keys(rk, [0; 16]);

    // S = GHASH(H, AAD || C || lengths)
    let (blocks, n_blocks) = ghash_blocks(aad, ct, ct_len);
    let s = ghash(h, blocks, n_blocks);

    // T = S XOR AES_K(J0), J0 = nonce || 0x00000001
    let mask = block_encrypt_with_round_keys(rk, ctr_block(nonce, 1));
    let mut computed: [u8; 16] = [0; 16];
    for i in 0..16 {
        computed[i] = s[i] ^ mask[i];
    }

    for i in 0..16 {
        assert(computed[i] == tag[i], "gcm tag mismatch");
    }
}

// ---------------------------------------------------------------------------------------------
// Tests (structural, against the STUB primitives -- real KAT vectors land with aes128/ghash libs)
// ---------------------------------------------------------------------------------------------

#[test]
fn test_ghash_block_count_and_layout() {
    let aad: [u8; AAD_LEN] = [0x17; AAD_LEN];
    let mut ct: [u8; MAX_PT_BYTES] = [0; MAX_PT_BYTES];
    for i in 0..50 {
        ct[i] = (i + 1) as u8;
    }
    let (blocks, n) = ghash_blocks(aad, ct, 50);
    // 50 bytes ct => ceil(50/16) = 4 ciphertext blocks; total = 1 + 4 + 1 = 6
    assert(n == 6);
    // AAD block
    assert(blocks[0][0] == 0x17);
    assert(blocks[0][12] == 0x17);
    assert(blocks[0][13] == 0); // padded
    // lengths block at index 5: AAD bits = 104 (0x68) in low byte of first 8; ct bits = 400 (0x190)
    assert(blocks[5][7] == 104);
    assert(blocks[5][14] == 0x01);
    assert(blocks[5][15] == 0x90);
}

#[test]
fn test_verify_tag_roundtrip() {
    // Build a tag with the same primitives, then verify it -- exercises the assembly + the
    // S XOR AES_K(J0) path end to end.
    let key: [u8; 16] = [5; 16];
    let nonce: [u8; 12] = [2; 12];
    let aad: [u8; AAD_LEN] = [0x17, 0x03, 0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0, 50];
    let mut ct: [u8; MAX_PT_BYTES] = [0; MAX_PT_BYTES];
    for i in 0..50 {
        ct[i] = (3 * i + 1) as u8;
    }
    let rk = expand_key(key);
    let h = block_encrypt_with_round_keys(rk, [0; 16]);
    let (blocks, n) = ghash_blocks(aad, ct, 50);
    let s = ghash(h, blocks, n);
    let mask = block_encrypt_with_round_keys(rk, ctr_block(nonce, 1));
    let mut tag: [u8; 16] = [0; 16];
    for i in 0..16 {
        tag[i] = s[i] ^ mask[i];
    }
    verify_tag(key, nonce, aad, ct, 50, tag);
}

#[test(should_fail_with = "gcm tag mismatch")]
fn test_verify_tag_rejects_bad_tag() {
    let key: [u8; 16] = [5; 16];
    let nonce: [u8; 12] = [2; 12];
    let aad: [u8; AAD_LEN] = [0x17, 0x03, 0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0, 50];
    let ct: [u8; MAX_PT_BYTES] = [0; MAX_PT_BYTES];
    let bad: [u8; 16] = [0xff; 16];
    verify_tag(key, nonce, aad, ct, 50, bad);
}
