//! AES-CTR decryption (the GCM confidentiality layer) for TLS 1.2 / AES-128-GCM.
//!
//! GCM decrypt = CTR-mode keystream XOR ciphertext. Per NIST SP 800-38D / RFC 5116:
//!   J0 = nonce(12) || 0x00000001            (96-bit nonce => J0 is nonce || counter=1)
//!   keystream block i (0-based) = AES_K( inc32(J0, i+1) )   for i = 0,1,2,...
//!     i.e. the FIRST plaintext block uses counter value J0+1 (= nonce||0x00000002),
//!     because counter J0 (= nonce||0x00000001) is reserved for the tag mask AES_K(J0)
//!     (computed in gcm_tag.nr).
//!   plaintext_block_i = ciphertext_block_i XOR keystream_block_i
//!
//! The 32-bit GCM counter starts at 2 for the data (counter 1 is reserved for the tag mask).
//!
//! Uses the shared `aes128` lib. We expand the key ONCE and reuse the round keys across every
//! counter block.

use aes128::{block_encrypt_with_round_keys, expand_key};
use crate::MAX_PT_BYTES;

// Number of 16-byte AES-CTR blocks the ciphertext can hold (fixed, compile-time). Must equal
// MAX_PT_BYTES / 16. This is the FULL record width -- GHASH (gcm_tag.nr) and the SHA256-of-ciphertext
// commitment (record_layer_tls12.nr) still cover all MAX_BLOCKS, so the whole record stays authenticated.
pub global MAX_BLOCKS: u32 = 158;

// PARTIAL DECRYPTION (TWO FIXED WINDOWS): AES-CTR is by far the dominant cost (~3.8K gates/block). In a
// real single-account Plaid /identity/get response the fields we read are FAR apart: `"limit":` sits at
// ~byte 657 (block ~41) while `"names":` sits at ~byte 1401 (block ~87) and the name string runs to
// ~block 94. A single prefix covering both would need ~96 blocks (>2^20). Instead we decrypt TWO
// COMPILE-TIME-FIXED block windows and SKIP the ~36-block gap between them:
//
//   WINDOW 1 (headers + chunk-size line + `"limit":` + its value): blocks [0, W1).
//   WINDOW 2 (`"names":` key + the holder-name string):            blocks [W2_START, W2_END).
//
// All other plaintext bytes are left ZERO. http::body and json::check operate over this buffer; lib.nr
// asserts body_start/limit_offset land inside window 1 and name_offset's whole worst-case read span
// lands inside window 2, so a prover can NEVER point a field hint at an undecrypted (still-zero) region.
//
// CRITICAL: the windows are COMPILE-TIME CONSTANTS, so every array index `16*blk + j` stays STATIC.
// A runtime/prover-positioned window would reintroduce dynamic indexing (catastrophically expensive in
// bb) AND break soundness. Do NOT make these runtime values.
//
// SOUNDNESS: each block uses its ABSOLUTE GCM counter (2 + blk) keyed off the nonce + the block's
// absolute comptime index -- never relative/prover-chosen. So a decrypted window block produces the
// exact same keystream as a full decrypt would for that block. Full-record authentication is unaffected
// (full-width GHASH in gcm_tag.nr + full-width SHA256-of-ciphertext in record_layer_tls12.nr).
//
// Window 1 ends below block 44; window 2 spans [86, 94). All three must be <= MAX_BLOCKS, and
// W1 <= W2_START (the windows must not overlap and window 1 comes first). Total decrypted blocks
// = W1 + (W2_END - W2_START) = 44 + 8 = 52; keep this <= ~66 to stay under 2^20.
//
// W1 ROBUSTNESS (Phase-1 W1 fix): bumped 43 -> 44 so the limit field's full worst-case forward read
// (limit_offset @657 + the 40-byte key+ws+digits span = 697 < 704 = 44*16) provably lands inside the
// decrypted window with a block of slack. lib.nr asserts `limit_offset + LIMIT_READ_SPAN <= W1_BYTES`
// (not merely `limit_offset < W1_BYTES`) so a hint near the window edge fails LOUDLY rather than
// reading undecrypted (zeroed) tail bytes as the value.
pub global W1: u32 = 44; // window 1: blocks [0, 44) = bytes [0, 704) -- covers limit @657 + value
pub global W2_START: u32 = 86; // window 2 start: block 86 = byte 1376 (name @1392 lands inside)
pub global W2_END: u32 = 94; // window 2 end (exclusive): block 94 = byte 1504 (name+span 1498 fits)

// Byte boundaries (used by lib.nr's in-window offset assertions).
pub global W1_BYTES: u32 = W1 * 16; // 768  -- body_start & limit_offset must be < this
pub global W2_START_BYTES: u32 = W2_START * 16; // 1344 -- name_offset must be >= this
pub global W2_END_BYTES: u32 = W2_END * 16; // 1568 -- name_offset + NAME_READ_SPAN must be <= this

/// Build the J0-based counter block for the i-th keystream block (0-based): nonce(12) || u32(start+i),
/// big-endian counter. For GCM data blocks `start` = 2 (counter 1 is the tag mask). The GCM spec only
/// increments the low 32 bits (inc32); a single /identity response is far under 2^32 blocks so we
/// treat the counter as a plain 32-bit value.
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

/// AES-128-GCM decrypt of the TWO fixed windows [0, W1) and [W2_START, W2_END) (counter starts at 2).
/// `ct` is zero-padded beyond `ct_len`; padding bytes XOR with keystream into don't-care output bytes
/// (the HTTP/JSON modules only read offsets the caller has asserted lie inside a window). Returns the
/// full MAX_PT_BYTES plaintext buffer with EVERY byte outside the two windows left ZERO.
///
/// The full record is still authenticated elsewhere (full-width GHASH + SHA256-of-ciphertext); this
/// only narrows the CONFIDENTIALITY decode to the regions we read. Each block still uses its ABSOLUTE
/// GCM counter (2 + blk), so the keystream is identical to a full decrypt for every window block.
pub fn decrypt(write_key: [u8; 16], nonce: [u8; 12], ct: [u8; MAX_PT_BYTES]) -> [u8; MAX_PT_BYTES] {
    let rk = expand_key(write_key);
    let mut pt: [u8; MAX_PT_BYTES] = [0; MAX_PT_BYTES];
    // WINDOW 1: blocks [0, W1) -- headers + chunk-size line + `"limit":` + its value.
    for blk in 0..W1 {
        // data block `blk` (0-based) uses GCM counter value 2 + blk (ABSOLUTE index -- soundness)
        let ks = block_encrypt_with_round_keys(rk, ctr_block(nonce, 2 + blk));
        for j in 0..16 {
            let idx = 16 * blk + j;
            pt[idx] = ct[idx] ^ ks[j];
        }
    }
    // WINDOW 2: blocks [W2_START, W2_END) -- `"names":` key + holder-name string. Absolute counter again.
    for blk in W2_START..W2_END {
        let ks = block_encrypt_with_round_keys(rk, ctr_block(nonce, 2 + blk));
        for j in 0..16 {
            let idx = 16 * blk + j;
            pt[idx] = ct[idx] ^ ks[j];
        }
    }
    pt
}

// ---------------------------------------------------------------------------------------------
// Tests (against the STUB cipher only -- real-vector tests land when aes128_lib is wired in)
// ---------------------------------------------------------------------------------------------

#[test]
fn test_ctr_block_layout() {
    let nonce: [u8; 12] = [9; 12];
    let b = ctr_block(nonce, 2);
    for i in 0..12 {
        assert(b[i] == 9);
    }
    assert(b[12] == 0);
    assert(b[13] == 0);
    assert(b[14] == 0);
    assert(b[15] == 2); // counter = 2 for the first data block
}

#[test]
fn test_decrypt_inverts_encrypt() {
    // With CTR mode, encrypt and decrypt are the SAME operation (XOR keystream). So decrypting twice
    // returns the original buffer regardless of the underlying block cipher -- a structural check.
    let key: [u8; 16] = [7; 16];
    let nonce: [u8; 12] = [3; 12];
    let mut ct: [u8; MAX_PT_BYTES] = [0; MAX_PT_BYTES];
    for i in 0..MAX_PT_BYTES {
        ct[i] = (i % 251) as u8;
    }
    let once = decrypt(key, nonce, ct);
    let twice = decrypt(key, nonce, once);
    // CTR is its own inverse over each DECRYPTED WINDOW. Bytes outside the two windows are intentionally
    // left zero by both passes (undecrypted region), so the round-trip identity only holds in-window.
    for i in 0..W1_BYTES {
        assert(twice[i] == ct[i]); // window 1
    }
    for i in W1_BYTES..W2_START_BYTES {
        assert(twice[i] == 0); // gap between the windows stays zero
    }
    for i in W2_START_BYTES..W2_END_BYTES {
        assert(twice[i] == ct[i]); // window 2
    }
    for i in W2_END_BYTES..MAX_PT_BYTES {
        assert(twice[i] == 0); // tail past window 2 stays zero
    }
}
