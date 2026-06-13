use aes128::{block_encrypt_with_round_keys, expand_key};

global N: u32 = 62; // matches the 62 decrypted data blocks (W1=48 + 14)

// Expand key once, then encrypt N counter blocks (the CTR keystream path). Output XOR-folded so
// the optimizer can't drop any block.
fn main(key: pub [u8; 16], blocks: [[u8; 16]; N]) -> pub [u8; 16] {
    let rk = expand_key(key);
    let mut acc: [u8; 16] = [0; 16];
    for i in 0..N {
        let e = block_encrypt_with_round_keys(rk, blocks[i]);
        for j in 0..16 {
            acc[j] ^= e[j];
        }
    }
    acc
}
