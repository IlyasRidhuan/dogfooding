fn main(
    px: pub [u8; 32],
    py: [u8; 32],
    sig: [u8; 64],
    h: [u8; 32],
) -> pub bool {
    std::ecdsa_secp256k1::verify_signature(px, py, sig, h)
}
