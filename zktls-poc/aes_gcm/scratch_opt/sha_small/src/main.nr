use sha256::sha256_var;

// 64-byte buffer -> isolate per-(small)-hash fixed cost; compare to sha_n (2528B) for per-block slope.
global N: u32 = 64;

fn main(msg: [u8; N], len: pub u32) -> pub [u8; 32] {
    sha256_var(msg, len)
}
