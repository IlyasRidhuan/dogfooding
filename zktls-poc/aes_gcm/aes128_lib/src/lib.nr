//! AES-128 block cipher (FIPS-197), implemented for nargo 1.0.0-beta.21 and optimized for
//! UltraHonk / Barretenberg (bb). This is the first primitive for a TLS 1.2 AES-128-GCM in-ZK
//! decryption circuit (Plaid uses TLS1.2 + ECDHE-RSA-AES128-GCM-SHA256). GCM's CTR mode encrypts
//! many counter blocks under one key, so we expose `block_encrypt_with_round_keys` to expand the
//! key once and reuse the round keys.
//!
//! S-BOX OPTIMIZATION (bb-specific). SubBytes does 16 byte-substitutions/round * 10 rounds = 160
//! lookups, plus 40 SubWord substitutions in the key schedule = 200 S-box evaluations per
//! `block_encrypt(key, ..)`. Two ways to realize the S-box:
//!   (A) a 256-entry constant byte table indexed by the runtime byte, and
//!   (B) the algebraic GF(2^8) inverse + affine map (the way AES is "defined").
//! We chose (A) decisively. On bb a constant array indexed by a witness lowers to a ROM/read-style
//! constraint costing ~8 gates/access (measured: 160 table lookups = 1,277 gates net of I/O, so
//! ~7.98 gates each). The algebraic path (B) must emulate GF(2^8): a multiplicative inverse via
//! a^254 (square-and-multiply, each `gmul` is an 8-iteration bit loop of conditional XORs) plus
//! the affine transform. Measured on bb, the SAME 160 substitutions cost 516,927 gates the
//! algebraic way vs 1,410 with the table -- the table is ~366x cheaper. So the S-box table is NOT
//! the bottleneck of `block_encrypt` (it is ~1.6k of the ~11.4k total, ~14%); the byte-wise XORs
//! and shifts of AddRoundKey + MixColumns dominate, because every u8 op in bb is range-checked /
//! lowered to lookups. The table keeps SubBytes cheap so it never becomes the bottleneck.
//!
//! MixColumns uses the standard `xtime` (multiply-by-2 in GF(2^8), i.e. left shift then
//! conditionally XOR 0x1b). The conditional reduction is done branch-free with a multiply by the
//! high bit (`hi * 0x1b`) so it stays a flat arithmetic/lookup expression, not a witnessed branch.
//!
//! BENCHMARK (aztec-bb UltraHonk `gates` -> circuit_size, thin bin harness, baselines subtracted):
//!   full `block_encrypt(key, block)`               = 11,539  (net of 133-gate I/O baseline ~11,406)
//!   `block_encrypt_with_round_keys(rk, block)`      = 10,014  (10 rounds; rk supplied, GCM/CTR path)
//!   `expand_key` (key schedule alone)               =  4,120  (net of its 133-gate baseline ~3,987)
//!   S-box: 160 table lookups                        =  1,410  (~8 gates/lookup) vs 516,927 algebraic
//! So a TLS1.2-GCM circuit pays ~4k once for key expansion, then ~10k per 16-byte counter block
//! (reusing the round keys via `block_encrypt_with_round_keys`), plus GHASH (a separate primitive).
//!
//! beta.21 gotchas hit here: (1) comments must be ASCII-only (no em-dash/curly quotes) or the
//! lexer aborts. (2) array indexing must use a `u32` index -- indexing `SBOX` by a `u8` is rejected;
//! `SBOX[b as u32]` is required (the cast is free in-circuit). (3) `u8` `<<`/`>>` is width-checked,
//! so `xtime`'s top bit falls off the shift and no explicit `& 0xff` mask is needed. (4) nested
//! bin packages don't compile: aztec-nargo walks up to the enclosing lib's Nargo.toml and selects
//! it, so the gate-count bin harness must live OUTSIDE this lib dir (a sibling workspace depending
//! on it via `path`), not nested under it.
//! All correctness is checked bit-exact against the FIPS-197 Appendix A/B/C.1 known-answer vectors.

// AES S-box (FIPS-197 Fig. 7). Constant table; see S-BOX OPTIMIZATION above for why a table beats
// the algebraic GF(2^8) inverse on bb.
global SBOX: [u8; 256] = [
    0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
    0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
    0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
    0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
    0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
    0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
    0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
    0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
    0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
    0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
    0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
    0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
    0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
    0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
    0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
    0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16,
];

// Round constants for the key schedule (FIPS-197 5.2). Only the first byte of each Rcon word is
// non-zero; rcon[i] is that byte for round i (1-indexed in the spec; we index 0..9).
global RCON: [u8; 10] = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36];

fn sub_byte(b: u8) -> u8 {
    // beta.21 requires a u32 index (u8 indexing is rejected). The cast is free; bb still lowers
    // the constant-table read to a ROM-style lookup keyed on the witness byte.
    SBOX[b as u32]
}

/// Multiply-by-x (i.e. by 2) in GF(2^8) with the AES reduction polynomial 0x11b (FIPS-197 4.2.1).
/// Branch-free: take the high bit, shift left (the top bit falls off the u8), then XOR 0x1b iff the
/// high bit was set. `hi * 0x1b` is 0 or 0x1b -- a flat expression, no witnessed branch on bb.
fn xtime(b: u8) -> u8 {
    let hi = b >> 7; // 0 or 1
    (b << 1) ^ (hi * 0x1b)
}

/// GF(2^8) multiply, used only by MixColumns where the factors are the small constants {1,2,3}.
/// We special-case via xtime to keep it cheap: 2*b = xtime(b), 3*b = xtime(b) ^ b.
fn mul2(b: u8) -> u8 {
    xtime(b)
}
fn mul3(b: u8) -> u8 {
    xtime(b) ^ b
}

/// AES-128 key expansion (FIPS-197 5.2). Returns the 11 round keys (176 bytes) as 11 blocks of 16
/// bytes each, in the column-major byte order AddRoundKey consumes (round_keys[r][c*4 + row]).
pub fn expand_key(key: [u8; 16]) -> [[u8; 16]; 11] {
    // Work in 32-bit words: 44 words total (Nk=4, Nr=10 => Nb*(Nr+1)=44). Keep each word as 4 bytes
    // [w0,w1,w2,w3] = the column, so we never need endian juggling.
    let mut w: [[u8; 4]; 44] = [[0; 4]; 44];
    for i in 0..4 {
        w[i] = [key[4 * i], key[4 * i + 1], key[4 * i + 2], key[4 * i + 3]];
    }
    for i in 4..44 {
        let mut temp = w[i - 1];
        if i % 4 == 0 {
            // RotWord: cyclic left rotate the 4 bytes.
            temp = [temp[1], temp[2], temp[3], temp[0]];
            // SubWord: S-box each byte.
            temp = [sub_byte(temp[0]), sub_byte(temp[1]), sub_byte(temp[2]), sub_byte(temp[3])];
            // XOR the round constant into the first byte.
            temp[0] ^= RCON[i / 4 - 1];
        }
        let prev = w[i - 4];
        w[i] = [prev[0] ^ temp[0], prev[1] ^ temp[1], prev[2] ^ temp[2], prev[3] ^ temp[3]];
    }

    // Pack the 44 words into 11 round keys (4 words each), column-major bytes.
    let mut round_keys: [[u8; 16]; 11] = [[0; 16]; 11];
    for r in 0..11 {
        for c in 0..4 {
            let word = w[4 * r + c];
            for row in 0..4 {
                round_keys[r][4 * c + row] = word[row];
            }
        }
    }
    round_keys
}

// State is 16 bytes in column-major order: state[c*4 + r] is row r, column c (FIPS-197 3.4).

fn add_round_key(state: [u8; 16], rk: [u8; 16]) -> [u8; 16] {
    let mut out = state;
    for i in 0..16 {
        out[i] ^= rk[i];
    }
    out
}

fn sub_bytes(state: [u8; 16]) -> [u8; 16] {
    let mut out = state;
    for i in 0..16 {
        out[i] = sub_byte(state[i]);
    }
    out
}

/// ShiftRows (FIPS-197 5.1.2): row r is cyclically left-shifted by r. With column-major indexing
/// (index = col*4 + row) this is a fixed permutation of the 16 bytes.
fn shift_rows(s: [u8; 16]) -> [u8; 16] {
    [
        s[0], s[5], s[10], s[15],
        s[4], s[9], s[14], s[3],
        s[8], s[13], s[2], s[7],
        s[12], s[1], s[6], s[11],
    ]
}

/// MixColumns (FIPS-197 5.1.3): each column is multiplied by the fixed MDS matrix in GF(2^8).
fn mix_columns(s: [u8; 16]) -> [u8; 16] {
    let mut out = s;
    for c in 0..4 {
        let a0 = s[4 * c];
        let a1 = s[4 * c + 1];
        let a2 = s[4 * c + 2];
        let a3 = s[4 * c + 3];
        out[4 * c] = mul2(a0) ^ mul3(a1) ^ a2 ^ a3;
        out[4 * c + 1] = a0 ^ mul2(a1) ^ mul3(a2) ^ a3;
        out[4 * c + 2] = a0 ^ a1 ^ mul2(a2) ^ mul3(a3);
        out[4 * c + 3] = mul3(a0) ^ a1 ^ a2 ^ mul2(a3);
    }
    out
}

// ---- T-TABLE AES (folds SubBytes+ShiftRows+MixColumns into u32 lookups) ----

global TE0: [u32; 256] = [
    0xc66363a5, 0xf87c7c84, 0xee777799, 0xf67b7b8d, 0xfff2f20d, 0xd66b6bbd, 0xde6f6fb1, 0x91c5c554,
    0x60303050, 0x02010103, 0xce6767a9, 0x562b2b7d, 0xe7fefe19, 0xb5d7d762, 0x4dababe6, 0xec76769a,
    0x8fcaca45, 0x1f82829d, 0x89c9c940, 0xfa7d7d87, 0xeffafa15, 0xb25959eb, 0x8e4747c9, 0xfbf0f00b,
    0x41adadec, 0xb3d4d467, 0x5fa2a2fd, 0x45afafea, 0x239c9cbf, 0x53a4a4f7, 0xe4727296, 0x9bc0c05b,
    0x75b7b7c2, 0xe1fdfd1c, 0x3d9393ae, 0x4c26266a, 0x6c36365a, 0x7e3f3f41, 0xf5f7f702, 0x83cccc4f,
    0x6834345c, 0x51a5a5f4, 0xd1e5e534, 0xf9f1f108, 0xe2717193, 0xabd8d873, 0x62313153, 0x2a15153f,
    0x0804040c, 0x95c7c752, 0x46232365, 0x9dc3c35e, 0x30181828, 0x379696a1, 0x0a05050f, 0x2f9a9ab5,
    0x0e070709, 0x24121236, 0x1b80809b, 0xdfe2e23d, 0xcdebeb26, 0x4e272769, 0x7fb2b2cd, 0xea75759f,
    0x1209091b, 0x1d83839e, 0x582c2c74, 0x341a1a2e, 0x361b1b2d, 0xdc6e6eb2, 0xb45a5aee, 0x5ba0a0fb,
    0xa45252f6, 0x763b3b4d, 0xb7d6d661, 0x7db3b3ce, 0x5229297b, 0xdde3e33e, 0x5e2f2f71, 0x13848497,
    0xa65353f5, 0xb9d1d168, 0x00000000, 0xc1eded2c, 0x40202060, 0xe3fcfc1f, 0x79b1b1c8, 0xb65b5bed,
    0xd46a6abe, 0x8dcbcb46, 0x67bebed9, 0x7239394b, 0x944a4ade, 0x984c4cd4, 0xb05858e8, 0x85cfcf4a,
    0xbbd0d06b, 0xc5efef2a, 0x4faaaae5, 0xedfbfb16, 0x864343c5, 0x9a4d4dd7, 0x66333355, 0x11858594,
    0x8a4545cf, 0xe9f9f910, 0x04020206, 0xfe7f7f81, 0xa05050f0, 0x783c3c44, 0x259f9fba, 0x4ba8a8e3,
    0xa25151f3, 0x5da3a3fe, 0x804040c0, 0x058f8f8a, 0x3f9292ad, 0x219d9dbc, 0x70383848, 0xf1f5f504,
    0x63bcbcdf, 0x77b6b6c1, 0xafdada75, 0x42212163, 0x20101030, 0xe5ffff1a, 0xfdf3f30e, 0xbfd2d26d,
    0x81cdcd4c, 0x180c0c14, 0x26131335, 0xc3ecec2f, 0xbe5f5fe1, 0x359797a2, 0x884444cc, 0x2e171739,
    0x93c4c457, 0x55a7a7f2, 0xfc7e7e82, 0x7a3d3d47, 0xc86464ac, 0xba5d5de7, 0x3219192b, 0xe6737395,
    0xc06060a0, 0x19818198, 0x9e4f4fd1, 0xa3dcdc7f, 0x44222266, 0x542a2a7e, 0x3b9090ab, 0x0b888883,
    0x8c4646ca, 0xc7eeee29, 0x6bb8b8d3, 0x2814143c, 0xa7dede79, 0xbc5e5ee2, 0x160b0b1d, 0xaddbdb76,
    0xdbe0e03b, 0x64323256, 0x743a3a4e, 0x140a0a1e, 0x924949db, 0x0c06060a, 0x4824246c, 0xb85c5ce4,
    0x9fc2c25d, 0xbdd3d36e, 0x43acacef, 0xc46262a6, 0x399191a8, 0x319595a4, 0xd3e4e437, 0xf279798b,
    0xd5e7e732, 0x8bc8c843, 0x6e373759, 0xda6d6db7, 0x018d8d8c, 0xb1d5d564, 0x9c4e4ed2, 0x49a9a9e0,
    0xd86c6cb4, 0xac5656fa, 0xf3f4f407, 0xcfeaea25, 0xca6565af, 0xf47a7a8e, 0x47aeaee9, 0x10080818,
    0x6fbabad5, 0xf0787888, 0x4a25256f, 0x5c2e2e72, 0x381c1c24, 0x57a6a6f1, 0x73b4b4c7, 0x97c6c651,
    0xcbe8e823, 0xa1dddd7c, 0xe874749c, 0x3e1f1f21, 0x964b4bdd, 0x61bdbddc, 0x0d8b8b86, 0x0f8a8a85,
    0xe0707090, 0x7c3e3e42, 0x71b5b5c4, 0xcc6666aa, 0x904848d8, 0x06030305, 0xf7f6f601, 0x1c0e0e12,
    0xc26161a3, 0x6a35355f, 0xae5757f9, 0x69b9b9d0, 0x17868691, 0x99c1c158, 0x3a1d1d27, 0x279e9eb9,
    0xd9e1e138, 0xebf8f813, 0x2b9898b3, 0x22111133, 0xd26969bb, 0xa9d9d970, 0x078e8e89, 0x339494a7,
    0x2d9b9bb6, 0x3c1e1e22, 0x15878792, 0xc9e9e920, 0x87cece49, 0xaa5555ff, 0x50282878, 0xa5dfdf7a,
    0x038c8c8f, 0x59a1a1f8, 0x09898980, 0x1a0d0d17, 0x65bfbfda, 0xd7e6e631, 0x844242c6, 0xd06868b8,
    0x824141c3, 0x299999b0, 0x5a2d2d77, 0x1e0f0f11, 0x7bb0b0cb, 0xa85454fc, 0x6dbbbbd6, 0x2c16163a,
];

fn rotr32_bytes(w: u32, n: u32) -> u32 {
    let bits = 8 * n;
    if n == 0 { w } else { (w >> bits) | (w << (32 - bits)) }
}

fn cols_to_u32(s: [u8; 16]) -> [u32; 4] {
    let mut c: [u32; 4] = [0; 4];
    for i in 0..4 {
        c[i] = ((s[4*i] as u32) << 24) | ((s[4*i+1] as u32) << 16) | ((s[4*i+2] as u32) << 8) | (s[4*i+3] as u32);
    }
    c
}

fn u32_to_cols(c: [u32; 4]) -> [u8; 16] {
    let mut s: [u8; 16] = [0; 16];
    for i in 0..4 {
        s[4*i]   = (c[i] >> 24) as u8;
        s[4*i+1] = ((c[i] >> 16) & 0xff) as u8;
        s[4*i+2] = ((c[i] >> 8) & 0xff) as u8;
        s[4*i+3] = (c[i] & 0xff) as u8;
    }
    s
}

fn byte_of(w: u32, b: u32) -> u32 { (w >> (8 * (3 - b))) & 0xff }

fn addrk_u32(state: [u32; 4], rk: [u8; 16]) -> [u32; 4] {
    let rkc = cols_to_u32(rk);
    let mut o: [u32; 4] = [0; 4];
    for c in 0..4 { o[c] = state[c] ^ rkc[c]; }
    o
}

pub fn block_encrypt_te2(rk: [[u8; 16]; 11], block: [u8; 16]) -> [u8; 16] {
    let mut st = addrk_u32(cols_to_u32(block), rk[0]);
    for round in 1..10 {
        let mut nx: [u32; 4] = [0; 4];
        for c in 0..4 {
            // ShiftRows: row r of output col c comes from input col (c+r)%4, byte r.
            let a0 = byte_of(st[c], 0);
            let a1 = byte_of(st[(c + 1) % 4], 1);
            let a2 = byte_of(st[(c + 2) % 4], 2);
            let a3 = byte_of(st[(c + 3) % 4], 3);
            nx[c] = TE0[a0] ^ rotr32_bytes(TE0[a1], 1) ^ rotr32_bytes(TE0[a2], 2) ^ rotr32_bytes(TE0[a3], 3);
        }
        st = addrk_u32(nx, rk[round]);
    }
    // Final round: SubBytes+ShiftRows (no MixColumns) directly on u32, then AddRoundKey.
    let mut fin: [u32; 4] = [0; 4];
    for c in 0..4 {
        let s0 = SBOX[byte_of(st[c], 0)] as u32;
        let s1 = SBOX[byte_of(st[(c + 1) % 4], 1)] as u32;
        let s2 = SBOX[byte_of(st[(c + 2) % 4], 2)] as u32;
        let s3 = SBOX[byte_of(st[(c + 3) % 4], 3)] as u32;
        fin[c] = (s0 << 24) | (s1 << 16) | (s2 << 8) | s3;
    }
    let out = addrk_u32(fin, rk[10]);
    u32_to_cols(out)
}


/// AES-128 encrypt one 16-byte block using pre-expanded round keys. GCM/CTR expands the key once
/// (via `expand_key`) and calls this per counter block.
pub fn block_encrypt_with_round_keys(rk: [[u8; 16]; 11], block: [u8; 16]) -> [u8; 16] {
    // T-table implementation (byte-exact vs the FIPS reference; ~42% fewer gates/block on bb).
    block_encrypt_te2(rk, block)
}

// Reference (kept for cross-check tests): straightforward SubBytes/ShiftRows/MixColumns/AddRoundKey.
pub fn block_encrypt_with_round_keys_ref(rk: [[u8; 16]; 11], block: [u8; 16]) -> [u8; 16] {
    let mut state = add_round_key(block, rk[0]);
    for round in 1..10 {
        state = sub_bytes(state);
        state = shift_rows(state);
        state = mix_columns(state);
        state = add_round_key(state, rk[round]);
    }
    state = sub_bytes(state);
    state = shift_rows(state);
    state = add_round_key(state, rk[10]);
    state
}

/// AES-128 encrypt one 16-byte block: expand the key, then run the 10 rounds.
pub fn block_encrypt(key: [u8; 16], block: [u8; 16]) -> [u8; 16] {
    let rk = expand_key(key);
    block_encrypt_with_round_keys(rk, block)
}

// ---------------------------------------------------------------------------------------------
// Tests -- FIPS-197 known-answer vectors (bit-exact)
// ---------------------------------------------------------------------------------------------

#[test]
fn test_sbox_spot() {
    // FIPS-197 Fig.7 spot checks.
    assert(SBOX[0x00] == 0x63);
    assert(SBOX[0x53] == 0xed);
    assert(SBOX[0xff] == 0x16);
}

#[test]
fn test_xtime() {
    // FIPS-197 4.2.1 worked example: {57}*{02} = {ae}, and the reduction case {80}*{02}={1b}.
    assert(xtime(0x57) == 0xae);
    assert(xtime(0x80) == 0x1b);
    // {57}*{13} = {fe} via 57*1 ^ 57*2 ^ 57*10 etc. -- check 3*{57} = {57}^xtime{57} = {f9}.
    assert(mul3(0x57) == 0xf9);
}

#[test]
fn test_key_expansion_appendix_a() {
    // FIPS-197 Appendix A.1, key = 2b7e151628aed2a6abf7158809cf4f3c.
    let key: [u8; 16] = [
        0x2b, 0x7e, 0x15, 0x16, 0x28, 0xae, 0xd2, 0xa6,
        0xab, 0xf7, 0x15, 0x88, 0x09, 0xcf, 0x4f, 0x3c,
    ];
    let rk = expand_key(key);
    // Round key 0 == the key.
    for i in 0..16 {
        assert(rk[0][i] == key[i]);
    }
    // Round key 1 = words w4..w7 = a0fafe17 88542cb1 23a33939 2a6c7605 (Appendix A.1).
    let rk1: [u8; 16] = [
        0xa0, 0xfa, 0xfe, 0x17, 0x88, 0x54, 0x2c, 0xb1,
        0x23, 0xa3, 0x39, 0x39, 0x2a, 0x6c, 0x76, 0x05,
    ];
    for i in 0..16 {
        assert(rk[1][i] == rk1[i]);
    }
    // Final round key (round 10) = words w40..w43 = d014f9a8 c9ee2589 e13f0cc8 b6630ca6.
    let rk10: [u8; 16] = [
        0xd0, 0x14, 0xf9, 0xa8, 0xc9, 0xee, 0x25, 0x89,
        0xe1, 0x3f, 0x0c, 0xc8, 0xb6, 0x63, 0x0c, 0xa6,
    ];
    for i in 0..16 {
        assert(rk[10][i] == rk10[i]);
    }
}

#[test]
fn test_encrypt_appendix_c1() {
    // FIPS-197 Appendix C.1 / the classic worked example:
    // key = 000102...0f, pt = 00112233445566778899aabbccddeeff, ct = 69c4e0d86a7b0430d8cdb78070b4c55a.
    let key: [u8; 16] = [
        0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07,
        0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f,
    ];
    let pt: [u8; 16] = [
        0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77,
        0x88, 0x99, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff,
    ];
    let ct: [u8; 16] = [
        0x69, 0xc4, 0xe0, 0xd8, 0x6a, 0x7b, 0x04, 0x30,
        0xd8, 0xcd, 0xb7, 0x80, 0x70, 0xb4, 0xc5, 0x5a,
    ];
    let out = block_encrypt(key, pt);
    for i in 0..16 {
        assert(out[i] == ct[i]);
    }
}

#[test]
fn test_encrypt_fips_example() {
    // FIPS-197 worked-example vector (the one in the task prompt):
    // key=2b7e151628aed2a6abf7158809cf4f3c, pt=3243f6a8885a308d313198a2e0370734,
    // ct=3925841d02dc09fbdc118597196a0b32.
    let key: [u8; 16] = [
        0x2b, 0x7e, 0x15, 0x16, 0x28, 0xae, 0xd2, 0xa6,
        0xab, 0xf7, 0x15, 0x88, 0x09, 0xcf, 0x4f, 0x3c,
    ];
    let pt: [u8; 16] = [
        0x32, 0x43, 0xf6, 0xa8, 0x88, 0x5a, 0x30, 0x8d,
        0x31, 0x31, 0x98, 0xa2, 0xe0, 0x37, 0x07, 0x34,
    ];
    let ct: [u8; 16] = [
        0x39, 0x25, 0x84, 0x1d, 0x02, 0xdc, 0x09, 0xfb,
        0xdc, 0x11, 0x85, 0x97, 0x19, 0x6a, 0x0b, 0x32,
    ];
    let out = block_encrypt(key, pt);
    for i in 0..16 {
        assert(out[i] == ct[i]);
    }
}

#[test]
fn test_reuse_round_keys_matches() {
    // block_encrypt and block_encrypt_with_round_keys must agree (the GCM reuse path).
    let key: [u8; 16] = [
        0x2b, 0x7e, 0x15, 0x16, 0x28, 0xae, 0xd2, 0xa6,
        0xab, 0xf7, 0x15, 0x88, 0x09, 0xcf, 0x4f, 0x3c,
    ];
    let rk = expand_key(key);
    let b0: [u8; 16] = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1];
    let b1: [u8; 16] = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2];
    let e0 = block_encrypt_with_round_keys(rk, b0);
    let e1 = block_encrypt_with_round_keys(rk, b1);
    assert(e0 == block_encrypt(key, b0));
    assert(e1 == block_encrypt(key, b1));
    // Distinct inputs under the same key give distinct outputs.
    assert(e0 != e1);
}

#[test]
fn test_ttable_matches_ref() {
    let key: [u8; 16] = [0x2b,0x7e,0x15,0x16,0x28,0xae,0xd2,0xa6,0xab,0xf7,0x15,0x88,0x09,0xcf,0x4f,0x3c];
    let rk = expand_key(key);
    let pts: [[u8;16];3] = [
        [0x32,0x43,0xf6,0xa8,0x88,0x5a,0x30,0x8d,0x31,0x31,0x98,0xa2,0xe0,0x37,0x07,0x34],
        [0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15],
        [0xff;16],
    ];
    for i in 0..3 {
        assert(block_encrypt_with_round_keys(rk, pts[i]) == block_encrypt_with_round_keys_ref(rk, pts[i]), "ttable vs ref");
    }
}
