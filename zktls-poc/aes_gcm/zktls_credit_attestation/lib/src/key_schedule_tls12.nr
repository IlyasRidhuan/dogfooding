//! Module 2 (TLS 1.2) -- key schedule (PRF = P_SHA256) + handshake binding (Finished).
//!
//! Replaces the TLS 1.3 HKDF key_schedule. TLS 1.2 (RFC 5246 5) defines:
//!   PRF(secret, label, seed) = P_SHA256(secret, label || seed)
//!   P_hash(secret, seed) = HMAC(secret, A(1)||seed) || HMAC(secret, A(2)||seed) || ...
//!     where A(0)=seed, A(i)=HMAC(secret, A(i-1)).
//!
//! KEY BLOCK (RFC 5246 6.3):
//!   key_block = PRF(master_secret, "key expansion", server_random || client_random)
//! For TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256 (RFC 5288) the key block is partitioned as:
//!   client_write_key(16) || server_write_key(16) || client_write_IV(4) || server_write_IV(4)
//!   (NO MAC keys -- GCM is AEAD). Total = 40 bytes => PRF must emit 40 bytes => P_SHA256 needs
//!   ceil(40/32) = 2 HMAC output blocks (A(1), A(2)).
//!   The server_write_IV(4) is exactly the implicit GCM IV used by record_layer_tls12::nonce.
//!
//! FINISHED (RFC 5246 7.4.9):
//!   verify_data = PRF(master_secret, finished_label, Hash(handshake_messages))[0..12]
//!   finished_label = "server finished" for the server Finished.
//!   Hash = SHA-256 for these suites; verify_data is 12 bytes => one P_SHA256 block (A(1)) truncated.
//!
//! NOTE vs TLS 1.3: the binding secret is the (prover-supplied) master_secret -- the SAME secret
//! produces BOTH the traffic keys AND the server Finished, so the Finished check (over the attested
//! transcript hash) is what stops a prover supplying keys that decrypt the genuine ciphertext to a
//! forged plaintext. (TLS 1.3 split these into app/handshake traffic secrets; here it is one
//! master_secret + the two randoms.)

use sha256::sha256_var;

pub struct Handshake {
    pub master_secret: [u8; 48], // TLS 1.2 master secret (48 bytes) -> key block + Finished
    pub server_random: [u8; 32], // ServerHello.random
    pub client_random: [u8; 32], // ClientHello.random
    pub server_finished: [u8; 12], // server Finished verify_data (12 bytes in TLS 1.2)
    pub transcript_hash: [u8; 32], // SHA-256 of the handshake messages the Finished covers
}

// ---- HMAC-SHA256 (RFC 2104) for a 48-byte key and a variable-length message ----------------
// master_secret is 48 bytes (<= 64 block size, so no key pre-hash). Message buffers here are small
// and fixed-capacity; `msg_len` is the real length.
//
// MAX_MSG must cover the largest P_SHA256 HMAC message we feed:
//   - label || seed for the key block: len("key expansion")=13 + 64 (two randoms) = 77, then A(i)
//     prepends a 32-byte A value => inner message = 32 + 77 = 109 (for HMAC over A(i-1)||seed) OR
//     the A(1)=HMAC(secret, seed) where seed = label||randoms = 77.
//   - For Finished: len("server finished")=15 + 32 (transcript) = 47, plus A prepend 32 => 79.
// We size MAX_MSG = 128 (comfortably above 109) and the HMAC scratch = 64 + 128 = 192.
global MAX_MSG: u32 = 128;

fn hmac_sha256<let M: u32>(key: [u8; 48], msg: [u8; M], msg_len: u32) -> [u8; 32] {
    let mut inner: [u8; 64 + MAX_MSG] = [0; 64 + MAX_MSG]; // (K' ^ ipad)[64] || msg
    let mut outer: [u8; 96] = [0; 96]; // (K' ^ opad)[64] || inner_hash[32]
    for i in 0..64 {
        let k = if i < 48 { key[i] } else { 0 };
        inner[i] = k ^ 0x36;
        outer[i] = k ^ 0x5c;
    }
    for i in 0..M {
        if (i as u32) < msg_len {
            inner[64 + i] = msg[i];
        }
    }
    let inner_hash = sha256_var(inner, 64 + msg_len);
    for i in 0..32 {
        outer[64 + i] = inner_hash[i];
    }
    sha256_var(outer, 96)
}

// P_SHA256 first two output blocks: returns A(1)-block (32) and A(2)-block (32) = 64 bytes, enough
// for the 40-byte key block and the 12-byte Finished. `seed` = label || seed_data (already concatenated).
//   A(1) = HMAC(secret, seed);   block1 = HMAC(secret, A(1) || seed)
//   A(2) = HMAC(secret, A(1));   block2 = HMAC(secret, A(2) || seed)
fn p_sha256_2blocks<let S: u32>(secret: [u8; 48], seed: [u8; S], seed_len: u32) -> [u8; 64] {
    // A(1) = HMAC(secret, seed)
    let a1 = hmac_sha256(secret, seed, seed_len);

    // msg1 = A(1)(32) || seed
    let mut msg1: [u8; 32 + S] = [0; 32 + S];
    for i in 0..32 {
        msg1[i] = a1[i];
    }
    for i in 0..S {
        if (i as u32) < seed_len {
            msg1[32 + i] = seed[i];
        }
    }
    let block1 = hmac_sha256(secret, msg1, 32 + seed_len);

    // A(2) = HMAC(secret, A(1))
    let mut a1buf: [u8; 32] = [0; 32];
    for i in 0..32 {
        a1buf[i] = a1[i];
    }
    let a2 = hmac_sha256(secret, a1buf, 32);

    // msg2 = A(2)(32) || seed
    let mut msg2: [u8; 32 + S] = [0; 32 + S];
    for i in 0..32 {
        msg2[i] = a2[i];
    }
    for i in 0..S {
        if (i as u32) < seed_len {
            msg2[32 + i] = seed[i];
        }
    }
    let block2 = hmac_sha256(secret, msg2, 32 + seed_len);

    let mut out: [u8; 64] = [0; 64];
    for i in 0..32 {
        out[i] = block1[i];
        out[32 + i] = block2[i];
    }
    out
}

// P_SHA256 FIRST output block only (32 bytes). The TLS 1.2 server Finished verify_data is just the
// first 12 bytes of P_SHA256, so it needs only A(1)-block (block1); the A(2)/block2 path computed by
// `p_sha256_2blocks` is dead work for the Finished bind. This produces a byte-identical block1 to the
// 2-block variant (same A(1) = HMAC(secret, seed), same block1 = HMAC(secret, A(1) || seed)).
//   A(1) = HMAC(secret, seed);   block1 = HMAC(secret, A(1) || seed)
fn p_sha256_1block<let S: u32>(secret: [u8; 48], seed: [u8; S], seed_len: u32) -> [u8; 32] {
    // A(1) = HMAC(secret, seed)
    let a1 = hmac_sha256(secret, seed, seed_len);

    // msg1 = A(1)(32) || seed
    let mut msg1: [u8; 32 + S] = [0; 32 + S];
    for i in 0..32 {
        msg1[i] = a1[i];
    }
    for i in 0..S {
        if (i as u32) < seed_len {
            msg1[32 + i] = seed[i];
        }
    }
    hmac_sha256(secret, msg1, 32 + seed_len)
}

/// Derive (server_write_key[16], server_write_IV[4]) from the master secret + the two randoms.
///   key_block = PRF(master_secret, "key expansion", server_random || client_random)
///   layout: client_write_key(16) || server_write_key(16) || client_write_IV(4) || server_write_IV(4)
/// We only need the SERVER write key + IV (we're decrypting the s2c response).
pub fn derive(hs: Handshake) -> ([u8; 16], [u8; 4]) {
    // seed = "key expansion"(13) || server_random(32) || client_random(32) = 77 bytes
    let label = "key expansion".as_bytes(); // 13
    let mut seed: [u8; 77] = [0; 77];
    for i in 0..13 {
        seed[i] = label[i];
    }
    for i in 0..32 {
        seed[13 + i] = hs.server_random[i];
        seed[13 + 32 + i] = hs.client_random[i];
    }
    let kb = p_sha256_2blocks(hs.master_secret, seed, 77); // 64 bytes (need first 40)

    let mut server_write_key: [u8; 16] = [0; 16];
    for i in 0..16 {
        server_write_key[i] = kb[16 + i]; // skip client_write_key(16)
    }
    let mut server_write_iv: [u8; 4] = [0; 4];
    for i in 0..4 {
        // offset = 32 (both write keys) + 4 (client_write_IV) = 36
        server_write_iv[i] = kb[36 + i];
    }
    (server_write_key, server_write_iv)
}

/// Bind the master secret to the attested session: recompute the server Finished verify_data over
/// the attested transcript hash and assert it matches `hs.server_finished`.
///   verify_data = PRF(master_secret, "server finished", transcript_hash)[0..12]
pub fn assert_session(hs: Handshake, transcript_hash: [u8; 32]) {
    // seed = "server finished"(15) || transcript_hash(32) = 47 bytes
    let label = "server finished".as_bytes(); // 15
    let mut seed: [u8; 47] = [0; 47];
    for i in 0..15 {
        seed[i] = label[i];
    }
    for i in 0..32 {
        seed[15 + i] = transcript_hash[i];
    }
    // verify_data is the first 12 bytes of P_SHA256, which live entirely in the FIRST output block,
    // so a single P_SHA256 block suffices (the 2-block variant's A(2)/block2 is dead work here).
    let out = p_sha256_1block(hs.master_secret, seed, 47); // first 12 bytes are verify_data
    for i in 0..12 {
        assert(out[i] == hs.server_finished[i], "server Finished mismatch");
    }
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------
// NOTE: these are SELF-CONSISTENCY / structural tests. Real RFC-5246 KAT vectors (a known
// master_secret + randoms -> key_block, and a known transcript -> verify_data) should be added from
// a Python `tls` PRF reference -- see docs/zktls-credit-attestation-circuit.md.

#[test]
fn test_derive_runs_and_sizes() {
    let hs = Handshake {
        master_secret: [0x0b; 48],
        server_random: [0x01; 32],
        client_random: [0x02; 32],
        server_finished: [0; 12],
        transcript_hash: [0x03; 32],
    };
    let (k, iv) = derive(hs);
    // sanity: derived material is not trivially all-zero (HMAC mixed it)
    let mut any = false;
    for i in 0..16 {
        if k[i] != 0 {
            any = true;
        }
    }
    assert(any, "server_write_key should be derived");
    let _ = iv;
}

#[test]
fn test_finished_binding_roundtrip() {
    // Build verify_data with the SAME PRF, then assert_session accepts it (structural).
    let ms: [u8; 48] = [0x0b; 48];
    let th: [u8; 32] = [0x09; 32];
    let label = "server finished".as_bytes();
    let mut seed: [u8; 47] = [0; 47];
    for i in 0..15 {
        seed[i] = label[i];
    }
    for i in 0..32 {
        seed[15 + i] = th[i];
    }
    let out = p_sha256_2blocks(ms, seed, 47);
    let mut vd: [u8; 12] = [0; 12];
    for i in 0..12 {
        vd[i] = out[i];
    }
    let hs = Handshake {
        master_secret: ms,
        server_random: [0; 32],
        client_random: [0; 32],
        server_finished: vd,
        transcript_hash: th,
    };
    assert_session(hs, th);
}

#[test(should_fail_with = "server Finished mismatch")]
fn test_finished_binding_rejects_wrong_transcript() {
    let ms: [u8; 48] = [0x0b; 48];
    let th: [u8; 32] = [0x09; 32];
    let label = "server finished".as_bytes();
    let mut seed: [u8; 47] = [0; 47];
    for i in 0..15 {
        seed[i] = label[i];
    }
    for i in 0..32 {
        seed[15 + i] = th[i];
    }
    let out = p_sha256_2blocks(ms, seed, 47);
    let mut vd: [u8; 12] = [0; 12];
    for i in 0..12 {
        vd[i] = out[i];
    }
    let hs = Handshake {
        master_secret: ms,
        server_random: [0; 32],
        client_random: [0; 32],
        server_finished: vd,
        transcript_hash: th,
    };
    let mut bad = th;
    bad[0] = bad[0] ^ 1;
    assert_session(hs, bad);
}
