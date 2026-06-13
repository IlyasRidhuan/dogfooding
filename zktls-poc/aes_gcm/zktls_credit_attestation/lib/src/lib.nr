//! In-ZK AEAD ciphertext attestation -- TLS 1.2 / AES-128-GCM (semi-trusted attestor model).
//!
//! This is the INTEGRATED circuit: it performs full in-ZK AES-128-GCM decryption + tag verification
//! using the real `aes128` and `ghash` primitive libs. Real Plaid serves over TLS 1.2 with
//! ECDHE-RSA-AES128-GCM-SHA256, so this circuit (not the parallel `chacha/` ChaCha20-Poly1305
//! circuit) is the one wired into the reputation contract. Three public inputs
//! `[owner_id, min_credit_limit, name_commitment]` with one VK per tier threshold, so the
//! `reputation.verify_attestation` contract interface is unchanged.
//!
//! Trust anchor: an INDEPENDENT, KEY-BLIND relay's Schnorr-Grumpkin-Poseidon2 signature over the
//! Poseidon2 message-Field binding { host, record_commitments, time } (relay-attested SNI). Modules:
//!
//!   msg_spec           0. AUTHORITATIVE byte->field + Poseidon2 layout (relay mirrors it)
//!   attestation        1. verify relay Schnorr sig; pinned host; membership
//!   key_schedule_tls12 2. TLS 1.2 PRF=P_SHA256 key block -> server write key(16)/IV(4); Finished bind
//!   record_layer_tls12 3. TLS 1.2 GCM nonce = implicit_iv(4)||explicit_nonce(8); 13-byte AAD; commitment
//!   gcm_tag            4. AES-128-GCM tag: H=AES_K(0), GHASH, T=S XOR AES_K(J0)  [uses aes128+ghash]
//!   aead_gcm           5. AES-128-CTR decryption (counter starts at 2)           [uses aes128]
//!   http               6. strip HTTP framing; enforce identity encoding
//!   json               7. credit predicate: limit >= MIN; commit name
//!
//! SINGLE-ACCOUNT ONLY (reads one account's fields; multi-account hardening TODO in json.nr).

mod msg_spec;
mod attestation;
mod key_schedule_tls12;
mod record_layer_tls12;
mod gcm_tag;
mod aead_gcm;
mod http;
mod json;

pub use attestation::RelayAttestation;
pub use key_schedule_tls12::Handshake;
pub use record_layer_tls12::AeadRecord;

// Response sizing. MAX_PT_WORDS must equal MAX_PT_BYTES / 4; gcm_tag/aead_gcm MAX_BLOCKS = MAX_PT_BYTES/16.
// 2528 B = 158 AES blocks, enough for a real single-account /identity/get response (~2519 B).
pub global MAX_PT_BYTES: u32 = 2528;
pub global MAX_PT_WORDS: u32 = 632;

// Relay attestation sizing (defined in attestation.nr's imports).
pub global MAX_HOST_LEN: u32 = 64;
pub global MAX_RECORDS: u32 = 8;

/// Prove the borrower's attested Plaid (TLS 1.2 / AES-128-GCM) response decrypts to a credit limit
/// >= MIN, returning the holder-name commitment. Generic over the pinned tier threshold (one VK per
/// tier). Same signature as the ChaCha circuit's `prove_credit_from_ciphertext`.
pub fn prove_credit_from_ciphertext<let MIN: u32>(
    owner_id: Field,
    min_credit_limit: Field,
    att: RelayAttestation,
    hs: Handshake,
    rec: AeadRecord,
    limit_offset: u32, // prover hint: byte offset of `"limit":` in the decrypted plaintext
    name_offset: u32, // prover hint: byte offset of `"names":["` in the decrypted plaintext
) -> Field {
    // public threshold must equal the constant baked into this VK
    assert(min_credit_limit as u64 == MIN as u64, "min_credit_limit must equal the pinned tier");

    // 1) authenticity: key-blind relay signed {host, record_commitments, time}; host == pinned Plaid.
    attestation::verify(att);

    // 2) derive the TLS 1.2 server write key/IV from the master secret + randoms, and bind the
    //    master secret to the real session via the server Finished over the attested transcript hash.
    let (write_key, write_iv) = key_schedule_tls12::derive(hs);
    key_schedule_tls12::assert_session(hs, hs.transcript_hash);

    // 3) GCM nonce = implicit_iv(4) || explicit_nonce(8); check AAD lines up with seq + ct_len;
    //    compute this record's commitment and assert membership in the relay's attested set.
    record_layer_tls12::assert_aad_consistent(rec);
    let record_nonce = record_layer_tls12::nonce(write_iv, rec.explicit_nonce);
    let ct_commitment = record_layer_tls12::commitment(rec);
    attestation::assert_record_member(att, ct_commitment);

    // 4) AES-128-GCM tag verify -- authenticates the ciphertext under the derived key (binding step).
    gcm_tag::verify_tag(
        write_key,
        record_nonce,
        rec.aad,
        rec.ciphertext,
        rec.ct_len,
        rec.tag,
    );

    // 5) decrypt (AES-128-CTR) -- ONLY the two fixed windows [0, W1) and [W2_START, W2_END). The full
    //    record stays authenticated by the full-width GHASH (step 4) + the Poseidon2-of-ciphertext
    //    commitment (step 3); this only narrows the confidentiality decode to the regions we read.
    let pt = aead_gcm::decrypt(write_key, record_nonce, rec.ciphertext);

    // 6) strip HTTP framing; enforce identity (uncompressed) encoding
    let (body_start, body_len) = http::body(pt, rec.ct_len);

    // SOUNDNESS (two-window partial decryption): every byte the predicate reads MUST lie inside a
    // DECRYPTED window; bytes outside the two windows are left zero by `decrypt`, so a prover must not
    // be able to point a field hint at that undecrypted (zeroed) region.
    //   * body_start + the HTTP header scan + `"limit":` + its value all live in WINDOW 1, so
    //     body_start and limit_offset must be inside [0, W1*16).
    //   * the `"names":` key + the whole worst-case name read (json::commit_name reads forward
    //     NAME_READ_SPAN bytes from name_offset) must lie inside WINDOW 2 [W2_START*16, W2_END*16).
    // json.nr also re-bounds the per-field forward read; these checks additionally pin the field into
    // the decrypted window so the zeroed gap/tail can never be read as field bytes.
    //
    // NAME_READ_SPAN = json: 8 (key) + MAX_WS(16) + 1 ([) + MAX_WS(16) + 1 (") + MAX_NAME(64) = 106.
    // LIMIT_READ_SPAN = json find_credit_limit: 8 (key) + MAX_WS(16) + 16 (digits) = 40.
    let name_read_span: u32 = 8 + 16 + 1 + 16 + 1 + 64;
    let limit_read_span: u32 = 8 + 16 + 16;
    // W1 ROBUSTNESS: assert each in-window field's WHOLE worst-case forward read lands inside the
    // decrypted window -- not just its start offset -- so a hint near the window edge fails loudly
    // rather than silently reading the undecrypted (zeroed) tail past W1_BYTES / W2_END_BYTES.
    assert(body_start < aead_gcm::W1_BYTES, "body_start outside decrypted window 1");
    assert(
        limit_offset + limit_read_span <= aead_gcm::W1_BYTES,
        "limit read span outside decrypted window 1",
    );
    assert(name_offset >= aead_gcm::W2_START_BYTES, "name_offset before decrypted window 2");
    assert(
        name_offset + name_read_span <= aead_gcm::W2_END_BYTES,
        "name read span outside decrypted window 2",
    );

    // 7) credit predicate -> name_commitment (returned as public_inputs[2])
    json::check::<MIN>(
        pt,
        body_start,
        body_len,
        owner_id,
        limit_offset,
        name_offset,
    )
}
