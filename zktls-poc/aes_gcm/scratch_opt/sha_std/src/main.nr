fn main(msg: [u8; 2528], len: pub u32) -> pub [u8; 32] {
    std::hash::sha256_var(msg, len as u64)
}
