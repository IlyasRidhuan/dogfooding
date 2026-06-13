// Standalone copy of the TLS 1.2 PRF key-schedule path (derive + assert_session) to attribute its
// gate cost in isolation. Mirrors key_schedule_tls12.nr exactly.
use sha256::sha256_var;

global MAX_MSG: u32 = 128;

fn hmac_sha256<let M: u32>(key: [u8; 48], msg: [u8; M], msg_len: u32) -> [u8; 32] {
    let mut inner: [u8; 64 + MAX_MSG] = [0; 64 + MAX_MSG];
    let mut outer: [u8; 96] = [0; 96];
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

fn p_sha256_2blocks<let S: u32>(secret: [u8; 48], seed: [u8; S], seed_len: u32) -> [u8; 64] {
    let a1 = hmac_sha256(secret, seed, seed_len);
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
    let mut a1buf: [u8; 32] = [0; 32];
    for i in 0..32 {
        a1buf[i] = a1[i];
    }
    let a2 = hmac_sha256(secret, a1buf, 32);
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


fn p_sha256_1block<let S: u32>(secret: [u8; 48], seed: [u8; S], seed_len: u32) -> [u8; 32] {
    let a1 = hmac_sha256(secret, seed, seed_len);
    let mut msg1: [u8; 32 + S] = [0; 32 + S];
    for i in 0..32 { msg1[i] = a1[i]; }
    for i in 0..S { if (i as u32) < seed_len { msg1[32 + i] = seed[i]; } }
    hmac_sha256(secret, msg1, 32 + seed_len)
}

fn main(master_secret: [u8; 48], server_random: [u8; 32], client_random: [u8; 32], transcript_hash: [u8; 32]) -> pub [u8; 64] {
    // derive
    let label = "key expansion".as_bytes();
    let mut seed: [u8; 77] = [0; 77];
    for i in 0..13 { seed[i] = label[i]; }
    for i in 0..32 {
        seed[13 + i] = server_random[i];
        seed[13 + 32 + i] = client_random[i];
    }
    let kb = p_sha256_2blocks(master_secret, seed, 77);

    // assert_session
    let label2 = "server finished".as_bytes();
    let mut seed2: [u8; 47] = [0; 47];
    for i in 0..15 { seed2[i] = label2[i]; }
    for i in 0..32 { seed2[15 + i] = transcript_hash[i]; }
    let vd1 = p_sha256_1block(master_secret, seed2, 47);
    let mut vd: [u8; 64] = [0; 64];
    for i in 0..32 { vd[i] = vd1[i]; }

    let mut out: [u8; 64] = [0; 64];
    for i in 0..64 { out[i] = kb[i] ^ vd[i]; }
    out
}
