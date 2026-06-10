//! Module 2 -- TLS 1.3 key schedule (HKDF / SHA-256) + handshake binding.
//!
//! Derives the server application-data write key + IV from the (prover-supplied)
//! server_application_traffic_secret, and BINDS that secret to the real session by recomputing the
//! server Finished MAC over the ATTESTED transcript hash. The Finished check is what stops a
//! malicious prover from supplying keys that decrypt the genuine ciphertext to a forged plaintext:
//! the only secret whose Finished matches the attestor-committed transcript is the real session's.
//!
//! All derivations are single-HMAC HKDF-Expand calls (output length <= 32 = SHA-256 HashLen, so the
//! T(1) block suffices). HMAC messages here are all <= 32 bytes, so `hmac_sha256` uses a 96-byte
//! scratch buffer (64-byte block-padded key XOR pad, then the message).

use sha256::sha256_var;

pub struct Handshake {
    pub server_app_secret: [u8; 32], // server_application_traffic_secret_0 -> write key/iv
    pub server_hs_secret: [u8; 32], // server_handshake_traffic_secret -> finished_key
    pub server_finished: [u8; 32], // the server Finished verify_data
    pub transcript_hash: [u8; 32], // handshake transcript hash the Finished MAC covers
}

// HMAC-SHA256 with a <=32-byte key and a <=32-byte message (RFC 2104). K is block-padded to 64.
fn hmac_sha256(key: [u8; 32], msg: [u8; 32], msg_len: u32) -> [u8; 32] {
    let mut inner: [u8; 96] = [0; 96]; // (K' ^ ipad)[64] || msg[0..msg_len]
    let mut outer: [u8; 96] = [0; 96]; // (K' ^ opad)[64] || inner_hash[32]
    for i in 0..64 {
        let k = if i < 32 { key[i] } else { 0 };
        inner[i] = k ^ 0x36;
        outer[i] = k ^ 0x5c;
    }
    for i in 0..32 {
        if i < msg_len {
            inner[64 + i] = msg[i];
        }
    }
    let inner_hash = sha256_var(inner, 64 + msg_len);
    for i in 0..32 {
        outer[64 + i] = inner_hash[i];
    }
    sha256_var(outer, 96)
}

// HKDF-Expand-Label (RFC 8446 7.1) for output length <= 32: returns the single T(1) HMAC block.
// `info` must already be the HkdfLabel struct bytes followed by the 0x01 counter; `info_len` its
// length. Caller truncates to the desired output length.
fn hkdf_expand_label_block(secret: [u8; 32], info: [u8; 32], info_len: u32) -> [u8; 32] {
    hmac_sha256(secret, info, info_len)
}

/// Derive (write_key[32], write_iv[12]) for ChaCha20-Poly1305 from the application traffic secret.
pub fn derive(secret: [u8; 32]) -> ([u8; 32], [u8; 12]) {
    // HkdfLabel("key"): u16(32)=0x0020 || len("tls13 key")=9 || "tls13 key" || ctx_len=0, then 0x01
    let mut info_key: [u8; 32] = [0; 32];
    info_key[0] = 0x00;
    info_key[1] = 0x20;
    info_key[2] = 0x09;
    let lk = "tls13 key".as_bytes();
    for i in 0..9 {
        info_key[3 + i] = lk[i];
    }
    info_key[12] = 0x00; // empty context
    info_key[13] = 0x01; // HKDF-Expand T(1) counter
    let key = hkdf_expand_label_block(secret, info_key, 14);

    // HkdfLabel("iv"): u16(12)=0x000c || len("tls13 iv")=8 || "tls13 iv" || ctx_len=0, then 0x01
    let mut info_iv: [u8; 32] = [0; 32];
    info_iv[0] = 0x00;
    info_iv[1] = 0x0c;
    info_iv[2] = 0x08;
    let li = "tls13 iv".as_bytes();
    for i in 0..8 {
        info_iv[3 + i] = li[i];
    }
    info_iv[11] = 0x00;
    info_iv[12] = 0x01;
    let iv_full = hkdf_expand_label_block(secret, info_iv, 13);
    let mut iv: [u8; 12] = [0; 12];
    for i in 0..12 {
        iv[i] = iv_full[i];
    }
    (key, iv)
}

/// Bind the supplied traffic secret to the attested session: recompute the server Finished MAC
/// over the attested transcript hash and assert it matches the attested verify_data.
pub fn assert_session(hs: Handshake, transcript_hash: [u8; 32]) {
    // finished_key = HKDF-Expand-Label(server_hs_secret, "finished", "", 32)
    let mut info_fin: [u8; 32] = [0; 32];
    info_fin[0] = 0x00;
    info_fin[1] = 0x20;
    info_fin[2] = 0x0e; // len("tls13 finished") = 14
    let lf = "tls13 finished".as_bytes();
    for i in 0..14 {
        info_fin[3 + i] = lf[i];
    }
    info_fin[17] = 0x00;
    info_fin[18] = 0x01;
    let finished_key = hkdf_expand_label_block(hs.server_hs_secret, info_fin, 19);

    // verify_data = HMAC(finished_key, transcript_hash)
    let verify_data = hmac_sha256(finished_key, transcript_hash, 32);
    for i in 0..32 {
        assert(verify_data[i] == hs.server_finished[i], "server Finished mismatch");
    }
}

// ---------------------------------------------------------------------------------------------
// Tests (vectors from a Python hmac/hashlib HKDF-Expand-Label reference)
// ---------------------------------------------------------------------------------------------

fn vec_secret() -> [u8; 32] {
    [
        0x03, 0x08, 0x0d, 0x12, 0x17, 0x1c, 0x21, 0x26, 0x2b, 0x30, 0x35, 0x3a, 0x3f, 0x44, 0x49,
        0x4e, 0x53, 0x58, 0x5d, 0x62, 0x67, 0x6c, 0x71, 0x76, 0x7b, 0x80, 0x85, 0x8a, 0x8f, 0x94,
        0x99, 0x9e,
    ]
}
fn vec_hs_secret() -> [u8; 32] {
    [
        0x07, 0x12, 0x1d, 0x28, 0x33, 0x3e, 0x49, 0x54, 0x5f, 0x6a, 0x75, 0x80, 0x8b, 0x96, 0xa1,
        0xac, 0xb7, 0xc2, 0xcd, 0xd8, 0xe3, 0xee, 0xf9, 0x04, 0x0f, 0x1a, 0x25, 0x30, 0x3b, 0x46,
        0x51, 0x5c,
    ]
}
fn vec_transcript() -> [u8; 32] {
    [
        0x01, 0x04, 0x07, 0x0a, 0x0d, 0x10, 0x13, 0x16, 0x19, 0x1c, 0x1f, 0x22, 0x25, 0x28, 0x2b,
        0x2e, 0x31, 0x34, 0x37, 0x3a, 0x3d, 0x40, 0x43, 0x46, 0x49, 0x4c, 0x4f, 0x52, 0x55, 0x58,
        0x5b, 0x5e,
    ]
}
fn vec_verify_data() -> [u8; 32] {
    [
        0x4f, 0xc2, 0xfd, 0x7a, 0xce, 0x40, 0x56, 0x65, 0xc0, 0xdd, 0x54, 0xf6, 0x8d, 0x54, 0xa2,
        0x16, 0xab, 0x92, 0x8a, 0x5b, 0x01, 0x4e, 0x38, 0x62, 0xee, 0xac, 0x9c, 0x20, 0xd4, 0x2f,
        0xe2, 0x47,
    ]
}

#[test]
fn test_derive_key_iv() {
    let (key, iv) = derive(vec_secret());
    let exp_key: [u8; 32] = [
        0x22, 0xa9, 0x5c, 0xbe, 0x40, 0x1d, 0xa6, 0xa9, 0xd6, 0xbc, 0x75, 0x9d, 0x40, 0x88, 0x33,
        0xe6, 0xb2, 0x98, 0x40, 0x0e, 0x1d, 0x98, 0x06, 0xc6, 0x92, 0x9a, 0x14, 0x7a, 0x14, 0x8f,
        0x3b, 0xcb,
    ];
    let exp_iv: [u8; 12] = [
        0xd4, 0xfd, 0xe6, 0x7a, 0xe8, 0xcb, 0x12, 0x68, 0xb5, 0xe6, 0xea, 0x9e,
    ];
    for i in 0..32 {
        assert(key[i] == exp_key[i]);
    }
    for i in 0..12 {
        assert(iv[i] == exp_iv[i]);
    }
}

#[test]
fn test_finished_binding_ok() {
    let hs = Handshake {
        server_app_secret: [0; 32],
        server_hs_secret: vec_hs_secret(),
        server_finished: vec_verify_data(),
        transcript_hash: vec_transcript(),
    };
    assert_session(hs, vec_transcript());
}

#[test(should_fail_with = "server Finished mismatch")]
fn test_finished_binding_rejects_wrong_transcript() {
    let hs = Handshake {
        server_app_secret: [0; 32],
        server_hs_secret: vec_hs_secret(),
        server_finished: vec_verify_data(),
        transcript_hash: vec_transcript(),
    };
    let mut bad = vec_transcript();
    bad[0] = bad[0] ^ 1; // a different handshake transcript must not validate
    assert_session(hs, bad);
}
