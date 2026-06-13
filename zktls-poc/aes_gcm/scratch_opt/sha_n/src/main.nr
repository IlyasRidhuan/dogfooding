use sha256::sha256_var;

// Single sha256_var over a 2528-byte buffer (the ct digest in record commitment is the biggest
// single SHA: SHA256(ciphertext[0..ct_len]) where ct_len can be the full record).
global N: u32 = 2528;

fn main(msg: [u8; N], len: pub u32) -> pub [u8; 32] {
    sha256_var(msg, len)
}
