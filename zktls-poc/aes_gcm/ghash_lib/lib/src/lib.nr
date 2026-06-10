//! GHASH -- the GCM authenticator over GF(2^128), per NIST SP 800-38D / RFC 5288.
//! Optimized for UltraHonk / Barretenberg (bb). This is the field-arithmetic primitive for an
//! in-ZK TLS 1.2 AES-128-GCM tag check (it is independent of AES: pure GF(2^128) arithmetic).
//!
//! BIT ORDER (the classic GCM footgun). GCM uses the "bit-reflected" convention: within a 16-byte
//! block, byte 0 is the most-significant byte, and *within each byte the most-significant (0x80)
//! bit is the leftmost / highest-degree coefficient*. The reduction polynomial is
//! R = x^128 + x^7 + x^2 + x + 1, which in this layout is the constant 0xE1 in byte 0 (1110_0001 =
//! x^0 (the new x^128 term folds to bits for x^7,x^2,x^1,x^0)). We implement NIST SP 800-38D
//! Algorithm 1 (`X (dot) Y`) directly: scan the bits of X from the leftmost (byte 0, bit 0x80) to the
//! rightmost; maintain V = Y and after each step shift V "right" by one position in this
//! big-endian-byte/MSB-first-bit layout, folding in R whenever the bit shifted out was set.
//! No external bit-reflection is needed because we never convert to a little-endian integer: we
//! treat the [u8; 16] exactly as the spec's bit sequence b_0 b_1 ... b_127.
//!
//! REPRESENTATION (bb-specific). bb has no native binary field, so GF(2^128) multiply is built from
//! XOR + bit gating. The public API uses [u8; 16] (the GCM byte layout), but internally an element
//! is FOUR big-endian u32 limbs (limb[0] = bytes 0..3, with the field's bit 0 == bit 31 of limb[0]).
//! The 128 inner iterations of NIST Algorithm 1 each do:
//!   * a bit-gated XOR  Z ^= x_bit ? V : 0   -- 4 u32 XORs of `x_bit * V[j]` (x_bit is 0/1);
//!   * a 1-position right shift of V across the 4 limbs with a conditional R-fold (R = 0xE1000000
//!     in limb 0 in this layout).
//! WHY u32 LIMBS (measured): u32 `^` and shifts hit bb's lookup tables, and `x_bit * limb` plus the
//! XOR cost the same whether the limb is 8 or 32 bits wide -- so 4 u32 ops/iteration instead of 16
//! u8 ops is ~3x fewer constraints. Measured on aztec-bb UltraHonk: one gmul dropped from 57,268
//! (u8-byte version) to 19,537 - 4,120(baseline) ~= 15.4K gates (circuit_size). The byte<->limb
//! packing is big-endian and incurs no bit-reflection: we never form a little-endian integer, so
//! the [u8;16] is treated as the spec's bit sequence b_0 b_1 ... b_127 throughout.

global R0: u32 = 0xe1000000; // R folded into limb 0 (byte 0 = 0xe1) of the MSB-first layout

/// Pack 16 big-endian bytes into 4 big-endian u32 limbs (byte 0 -> top byte of limb 0).
fn to_limbs(b: [u8; 16]) -> [u32; 4] {
    let mut l: [u32; 4] = [0; 4];
    for j in 0..4 {
        l[j] = ((b[4 * j] as u32) << 24)
            | ((b[4 * j + 1] as u32) << 16)
            | ((b[4 * j + 2] as u32) << 8)
            | (b[4 * j + 3] as u32);
    }
    l
}

/// Unpack 4 big-endian u32 limbs back to 16 big-endian bytes.
fn from_limbs(l: [u32; 4]) -> [u8; 16] {
    let mut b: [u8; 16] = [0; 16];
    for j in 0..4 {
        b[4 * j] = (l[j] >> 24) as u8;
        b[4 * j + 1] = ((l[j] >> 16) & 0xff) as u8;
        b[4 * j + 2] = ((l[j] >> 8) & 0xff) as u8;
        b[4 * j + 3] = (l[j] & 0xff) as u8;
    }
    b
}

/// Extract bit `i` (0 = leftmost / MSB-first) of the limb form as a 0/1 u32.
/// i in [0,128): limb = i/32, bit position counts down from limb's bit 31.
fn bit_at(x: [u32; 4], i: u32) -> u32 {
    let w = x[i / 32];
    let shift = 31 - (i % 32); // u32 shift amount matches the u32 operand (bb requirement)
    (w >> shift) & 1
}

/// Shift a 4-limb GF(2^128) element one position "right" in GCM's MSB-first layout (toward higher
/// limb index / lower significance), folding in R when the bit falling off the end (bit 0 of
/// limb 3) was set. This is the `V <- V>>1 (^R)` step of NIST Algorithm 1.
fn shift_right_fold(v: [u32; 4]) -> [u32; 4] {
    let lsb = v[3] & 1; // coefficient of x^127; it wraps via R into x^128.. on the next position
    let mut out: [u32; 4] = [0; 4];
    let mut carry: u32 = 0; // bit shifted out of the previous (more-significant) limb
    for j in 0..4 {
        let cur = v[j];
        out[j] = (cur >> 1) | (carry << 31);
        carry = cur & 1;
    }
    out[0] = out[0] ^ (lsb * R0); // fold R into limb 0 if a bit fell off the end
    out
}

/// XOR two 16-byte GF(2^128) elements (field addition).
pub fn gadd(a: [u8; 16], b: [u8; 16]) -> [u8; 16] {
    let mut o: [u8; 16] = [0; 16];
    for i in 0..16 {
        o[i] = a[i] ^ b[i];
    }
    o
}

/// GF(2^128) multiplication `x (dot) y` per NIST SP 800-38D Algorithm 1 (the GCM `(dot)`).
/// EXACT SIGNATURE depended on by the GCM/circuit agents.
pub fn gmul(x: [u8; 16], y: [u8; 16]) -> [u8; 16] {
    let xl = to_limbs(x);
    let mut z: [u32; 4] = [0; 4];
    let mut v: [u32; 4] = to_limbs(y);
    for i in 0..128 {
        let xb = bit_at(xl, i); // 0 or 1
        // Z ^= xb ? V : 0  (bit-gated XOR, per limb).
        for j in 0..4 {
            z[j] = z[j] ^ (xb * v[j]);
        }
        v = shift_right_fold(v);
    }
    from_limbs(z)
}

// --- nibble H-table (the bb optimization; gmul above is kept as the reference/oracle) ------------
//
// GHASH multiplies a FIXED H against every block, and `X (dot) H` is a GF(2)-LINEAR map of X. So we
// precompute ONCE the 128 values V[i] = H (dot) x^i (V[0]=H, V[i+1]=shift_right_fold(V[i])), then
// group X's 128 bits into 32 nibbles and precompute T[k][v] = XOR of the V[]'s selected by nibble
// value v at nibble position k. Each per-block multiply becomes 32 nibble lookups + XORs instead of
// the 128-iteration bit loop. Nibble/byte windows are extracted with b>>4 / b&0xf (bb-cheap, byte
// aligned); non-byte-aligned windows need bit decomposition and measure WORSE. The ~22K-gate table
// build is paid ONCE and amortized over all blocks.
// MEASURED (aztec-bb UltraHonk, beta.21), 74-block GHASH: 1,241,582 -> 150,852 circuit_size (8.2x,
// -88%); per block ~1,688 vs ~16,786. 4-bit beats the 8-bit table for TLS records (<=~85 blocks).

// T[k][v] = XOR over set bits p (MSB-first, p in 0..4) of nibble value v  of  V[4k+p].
fn build_table(h: [u8; 16]) -> [[[u32; 4]; 16]; 32] {
    let mut v: [[u32; 4]; 128] = [[0; 4]; 128];
    let mut cur = to_limbs(h);
    for i in 0..128 {
        v[i] = cur;
        cur = shift_right_fold(cur);
    }
    let mut t: [[[u32; 4]; 16]; 32] = [[[0; 4]; 16]; 32];
    for k in 0..32 {
        let b0 = v[4 * k]; // nibble value bit 8 (MSB)
        let b1 = v[4 * k + 1]; // bit 4
        let b2 = v[4 * k + 2]; // bit 2
        let b3 = v[4 * k + 3]; // bit 1
        for value in 0..16 {
            let mut acc: [u32; 4] = [0; 4];
            if (value & 8) != 0 {
                for j in 0..4 {
                    acc[j] = acc[j] ^ b0[j];
                }
            }
            if (value & 4) != 0 {
                for j in 0..4 {
                    acc[j] = acc[j] ^ b1[j];
                }
            }
            if (value & 2) != 0 {
                for j in 0..4 {
                    acc[j] = acc[j] ^ b2[j];
                }
            }
            if (value & 1) != 0 {
                for j in 0..4 {
                    acc[j] = acc[j] ^ b3[j];
                }
            }
            t[k][value] = acc;
        }
    }
    t
}

// X (dot) H via prebuilt table: split X into 32 nibbles (MSB-first, byte-aligned) and XOR T[k][nib].
fn gmul_with_table(t: [[[u32; 4]; 16]; 32], x: [u8; 16]) -> [u32; 4] {
    let mut z: [u32; 4] = [0; 4];
    for i in 0..16 {
        let b = x[i] as u32;
        let hi = (b >> 4) & 0xf;
        let lo = b & 0xf;
        let shi = t[2 * i][hi];
        let slo = t[2 * i + 1][lo];
        for j in 0..4 {
            z[j] = z[j] ^ shi[j] ^ slo[j];
        }
    }
    z
}


// --- 8-bit (byte) H-table: 16 byte-positions x 256 entries. 16 lookups/block (vs 32 nibble) --------
// PROTOTYPE: net win past ~140 blocks (table build ~138K amortized). At 194 blocks measured WIN.
fn build_table8(h: [u8; 16]) -> [[[u32; 4]; 256]; 16] {
    let mut v: [[u32; 4]; 128] = [[0; 4]; 128];
    let mut cur = to_limbs(h);
    for i in 0..128 {
        v[i] = cur;
        cur = shift_right_fold(cur);
    }
    let mut t: [[[u32; 4]; 256]; 16] = [[[0; 4]; 256]; 16];
    for k in 0..16 {
        for value in 0..256 {
            let mut acc: [u32; 4] = [0; 4];
            for p in 0..8 {
                if (value & (1 << (7 - p))) != 0 {
                    let sel = v[8 * k + p];
                    for j in 0..4 {
                        acc[j] = acc[j] ^ sel[j];
                    }
                }
            }
            t[k][value] = acc;
        }
    }
    t
}

fn gmul_with_table8(t: [[[u32; 4]; 256]; 16], x: [u8; 16]) -> [u32; 4] {
    let mut z: [u32; 4] = [0; 4];
    for k in 0..16 {
        let sel = t[k][x[k] as u32];
        for j in 0..4 {
            z[j] = z[j] ^ sel[j];
        }
    }
    z
}

/// GHASH over `n_blocks` of the (compile-time-sized) `blocks` array, keyed by `h`.
/// Y_0 = 0; Y_i = (Y_{i-1} XOR block_i) (dot) H; returns Y_{n_blocks}.
/// Blocks beyond `n_blocks` are ignored. This is the GHASH used to build the GCM tag over
/// AAD || pad || ciphertext || pad || len-block (the caller assembles those 16-byte blocks).
/// Builds the H-table once, then does per-block nibble lookups (see build_table above).
pub fn ghash<let N: u32>(h: [u8; 16], blocks: [[u8; 16]; N], n_blocks: u32) -> [u8; 16] {
    let t = build_table8(h);
    let mut y: [u8; 16] = [0; 16];
    for i in 0..N {
        if i < n_blocks {
            let inp = gadd(y, blocks[i]);
            y = from_limbs(gmul_with_table8(t, inp));
        }
    }
    y
}

// =================================================================================================
// Tests -- NIST / McGrew & Viega "GCM" test vectors. The GHASH outputs below were cross-checked
// against a pure-Python SP 800-38D reference AND against the published GCM tags (tag = E(K,J0) XOR
// GHASH), so they are bit-exact and self-consistent with the standard.
// =================================================================================================

fn hx16(
    b0: u8, b1: u8, b2: u8, b3: u8, b4: u8, b5: u8, b6: u8, b7: u8,
    b8: u8, b9: u8, b10: u8, b11: u8, b12: u8, b13: u8, b14: u8, b15: u8,
) -> [u8; 16] {
    [b0, b1, b2, b3, b4, b5, b6, b7, b8, b9, b10, b11, b12, b13, b14, b15]
}

// --- gmul known-answer: H (dot) H for Test Case 2's H -------------------------------------------------
#[test]
fn test_gmul_kat() {
    // H  = 66e94bd4ef8a2c3b884cfa59ca342b2e
    let h = hx16(
        0x66, 0xe9, 0x4b, 0xd4, 0xef, 0x8a, 0x2c, 0x3b,
        0x88, 0x4c, 0xfa, 0x59, 0xca, 0x34, 0x2b, 0x2e,
    );
    // gmul(H,H) = a569901bb4b18906f5059d24465c904d  (Python SP800-38D reference)
    let expected = hx16(
        0xa5, 0x69, 0x90, 0x1b, 0xb4, 0xb1, 0x89, 0x06,
        0xf5, 0x05, 0x9d, 0x24, 0x46, 0x5c, 0x90, 0x4d,
    );
    let got = gmul(h, h);
    for i in 0..16 {
        assert(got[i] == expected[i], "gmul KAT mismatch");
    }
}

// gmul identity: X (dot) 1 == X, where "1" is the multiplicative identity in GCM's layout (0x80 in
// byte 0: the polynomial 1 = x^0, whose MSB-first leftmost bit is 0x80). This pins the bit order.
#[test]
fn test_gmul_identity() {
    let x = hx16(
        0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd, 0xef,
        0xfe, 0xdc, 0xba, 0x98, 0x76, 0x54, 0x32, 0x10,
    );
    let one = hx16(0x80, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
    let got = gmul(x, one);
    for i in 0..16 {
        assert(got[i] == x[i], "gmul identity failed");
    }
}

// gmul commutativity on arbitrary operands.
#[test]
fn test_gmul_commutes() {
    let a = hx16(
        0x66, 0xe9, 0x4b, 0xd4, 0xef, 0x8a, 0x2c, 0x3b,
        0x88, 0x4c, 0xfa, 0x59, 0xca, 0x34, 0x2b, 0x2e,
    );
    let b = hx16(
        0x03, 0x88, 0xda, 0xce, 0x60, 0xb6, 0xa3, 0x92,
        0xf3, 0x28, 0xc2, 0xb9, 0x71, 0xb2, 0xfe, 0x78,
    );
    let ab = gmul(a, b);
    let ba = gmul(b, a);
    for i in 0..16 {
        assert(ab[i] == ba[i], "gmul not commutative");
    }
}

// --- multi-block GHASH: McGrew & Viega Test Case 2 -----------------------------------------------
// GCM of P=0^128 under K=0, so GHASH input = C || len-block, H = AES_K(0). The resulting GHASH
// equals tag XOR E(K,J0), confirmed = f38cbb1ad69223dcc3457ae5b6b0f885.
#[test]
fn test_ghash_tc2() {
    let h = hx16(
        0x66, 0xe9, 0x4b, 0xd4, 0xef, 0x8a, 0x2c, 0x3b,
        0x88, 0x4c, 0xfa, 0x59, 0xca, 0x34, 0x2b, 0x2e,
    );
    let c = hx16(
        0x03, 0x88, 0xda, 0xce, 0x60, 0xb6, 0xa3, 0x92,
        0xf3, 0x28, 0xc2, 0xb9, 0x71, 0xb2, 0xfe, 0x78,
    );
    // len block: aad_bits=0 (8 bytes) || ct_bits=128 (8 bytes) = ...0x80.
    let lenblk = hx16(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x80);
    let blocks: [[u8; 16]; 2] = [c, lenblk];
    let expected = hx16(
        0xf3, 0x8c, 0xbb, 0x1a, 0xd6, 0x92, 0x23, 0xdc,
        0xc3, 0x45, 0x7a, 0xe5, 0xb6, 0xb0, 0xf8, 0x85,
    );
    let got = ghash(h, blocks, 2);
    for i in 0..16 {
        assert(got[i] == expected[i], "GHASH TC2 mismatch");
    }
}

// --- multi-block GHASH with AAD: McGrew & Viega Test Case 4 --------------------------------------
// 7 blocks: 2 AAD (padded) + 4 ciphertext (padded) + 1 len-block. Expected GHASH
// = 698e57f70e6ecc7fd9463b7260a9ae5f (= tag XOR E(K,J0), confirmed against the published tag).
#[test]
fn test_ghash_tc4() {
    let h = hx16(
        0xb8, 0x3b, 0x53, 0x37, 0x08, 0xbf, 0x53, 0x5d,
        0x0a, 0xa6, 0xe5, 0x29, 0x80, 0xd5, 0x3b, 0x78,
    );
    let blk0 = hx16(
        0xfe, 0xed, 0xfa, 0xce, 0xde, 0xad, 0xbe, 0xef,
        0xfe, 0xed, 0xfa, 0xce, 0xde, 0xad, 0xbe, 0xef,
    );
    let blk1 = hx16(
        0xab, 0xad, 0xda, 0xd2, 0, 0, 0, 0,
        0, 0, 0, 0, 0, 0, 0, 0,
    );
    let blk2 = hx16(
        0x42, 0x83, 0x1e, 0xc2, 0x21, 0x77, 0x74, 0x24,
        0x4b, 0x72, 0x21, 0xb7, 0x84, 0xd0, 0xd4, 0x9c,
    );
    let blk3 = hx16(
        0xe3, 0xaa, 0x21, 0x2f, 0x2c, 0x02, 0xa4, 0xe0,
        0x35, 0xc1, 0x7e, 0x23, 0x29, 0xac, 0xa1, 0x2e,
    );
    let blk4 = hx16(
        0x21, 0xd5, 0x14, 0xb2, 0x54, 0x66, 0x93, 0x1c,
        0x7d, 0x8f, 0x6a, 0x5a, 0xac, 0x84, 0xaa, 0x05,
    );
    let blk5 = hx16(
        0x1b, 0xa3, 0x0b, 0x39, 0x6a, 0x0a, 0xac, 0x97,
        0x3d, 0x58, 0xe0, 0x91, 0, 0, 0, 0,
    );
    // len block: aad_bits = 160 (0xa0) || ct_bits = 480 (0x1e0).
    let blk6 = hx16(0, 0, 0, 0, 0, 0, 0, 0xa0, 0, 0, 0, 0, 0, 0, 0x01, 0xe0);
    let blocks: [[u8; 16]; 7] = [blk0, blk1, blk2, blk3, blk4, blk5, blk6];
    let expected = hx16(
        0x69, 0x8e, 0x57, 0xf7, 0x0e, 0x6e, 0xcc, 0x7f,
        0xd9, 0x46, 0x3b, 0x72, 0x60, 0xa9, 0xae, 0x5f,
    );
    let got = ghash(h, blocks, 7);
    for i in 0..16 {
        assert(got[i] == expected[i], "GHASH TC4 mismatch");
    }
}

// n_blocks < N must ignore trailing blocks (the fixed-size-circuit padding path).
#[test]
fn test_ghash_n_blocks_subset() {
    let h = hx16(
        0x66, 0xe9, 0x4b, 0xd4, 0xef, 0x8a, 0x2c, 0x3b,
        0x88, 0x4c, 0xfa, 0x59, 0xca, 0x34, 0x2b, 0x2e,
    );
    let c = hx16(
        0x03, 0x88, 0xda, 0xce, 0x60, 0xb6, 0xa3, 0x92,
        0xf3, 0x28, 0xc2, 0xb9, 0x71, 0xb2, 0xfe, 0x78,
    );
    let lenblk = hx16(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x80);
    let garbage = hx16(0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
    // 4-wide array but only the first 2 count -> must equal the TC2 result.
    let blocks: [[u8; 16]; 4] = [c, lenblk, garbage, garbage];
    let expected = hx16(
        0xf3, 0x8c, 0xbb, 0x1a, 0xd6, 0x92, 0x23, 0xdc,
        0xc3, 0x45, 0x7a, 0xe5, 0xb6, 0xb0, 0xf8, 0x85,
    );
    let got = ghash(h, blocks, 2);
    for i in 0..16 {
        assert(got[i] == expected[i], "GHASH n_blocks subset mismatch");
    }
}
