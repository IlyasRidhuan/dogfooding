use ghash::ghash;

// Hypothetical: GHASH sized to the REAL record only (no 2528B max padding). A ~2519B Plaid response
// = 158 ct blocks + 1 AAD + 1 len = 160, so this is actually the same as ghash_n. Instead measure a
// SMALL count to get the per-block slope: 16 blocks.
global N: u32 = 16;

fn main(h: pub [u8; 16], blocks: [[u8; 16]; N]) -> pub [u8; 16] {
    ghash(h, blocks, N)
}
