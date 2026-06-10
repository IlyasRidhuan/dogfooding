//! In-ZK AEAD ciphertext attestation for the Plaid credit-tier check (semi-trusted attestor model).
//!
//! This is a drop-in alternative to `plaid_credit_check`: SAME three public inputs
//! `[owner_id, min_credit_limit, name_commitment]` and same per-tier-VK pattern, so the
//! `reputation.verify_attestation` contract interface is unchanged. The difference is the trust
//! model: the TRUST ANCHOR is an INDEPENDENT, KEY-BLIND RELAY's secp256k1 signature (relay-attested
//! SNI). The relay forwards the
//! TLS byte stream and signs a binding over { server host, per-s2c-record ciphertext commitments,
//! time } -- it never sees keys or plaintext. THIS circuit verifies that relay signature, asserts
//! the relay-attested host is the pinned Plaid host (a non-vacuous server-identity check, since the
//! host is signed by the relay rather than chosen by the prover), asserts the record it decrypted is
//! one the relay attested, and proves in-ZK that the ciphertext decrypts (ChaCha20-Poly1305) to a
//! Plaid /identity JSON whose credit limit clears the threshold. Nobody but the prover's browser ever
//! sees the financial plaintext.
//!
//! Module map (see zktls-poc/README.md "ciphertext attestation" + the design sketch):
//!   attestation   1. verify the RELAY secp256k1 sig over {host, record_commitments, time}; relay
//!                    -attested SNI = pinned host; membership of the decrypted record's commitment
//!   key_schedule  2. TLS 1.3 HKDF -> server write key/iv; bind to the handshake (Finished MAC)
//!   record_layer  3. per-record nonce; compute the record's ciphertext commitment (ct_commitment)
//!   poly1305      4. AEAD tag verification (authenticates the ciphertext under the derived key)
//!   aead          5. ChaCha20 decryption (uses the `chacha20` lib)
//!   http          6. strip HTTP framing; enforce `Content-Encoding: identity`
//!   json          7. credit predicate: limit >= MIN; commit to the holder name
//!
//! SINGLE-ACCOUNT ONLY: the JSON predicate (module 7) assumes the /identity response contains
//! EXACTLY ONE account, so the `"limit"` / `"names"` keys are unique and a prover-supplied offset
//! hint can only point at the genuine field. Request it with Plaid `options.account_ids = [<one
//! credit account>]`. With multiple accounts the keys are not unique and a prover could select a
//! different (higher-limit) account -- see the multi-account hardening note in `json.nr`.
//!
//! STATUS: all 7 modules real; trust anchor = RELAY-ATTESTED SNI (no in-circuit X.509 / cert
//! verify). Validated END-TO-END: `aztec-nargo execute` solves the witness over a coherent
//! Prover.toml (HKDF keys -> ChaCha encrypt -> Poly1305 tag -> per-record commitment -> the relay's
//! secp256k1 sig over {host, record_commitments, time} -> Finished, all consistent), with the
//! decrypted record's commitment a member of the relay's attested set; negative tests cover a
//! tampered tag, a non-member record, and a wrong host. Remaining work is integration (wiring the
//! REAL relay output into capture-client / wasm, the registered relay key), not circuit logic.

mod attestation;
mod key_schedule;
mod record_layer;
mod poly1305;
mod aead;
mod http;
mod json;

pub use attestation::RelayAttestation;
pub use key_schedule::Handshake;
pub use record_layer::AeadRecord;

// Response sizing. MAX_PT_WORDS must equal MAX_PT_BYTES / 4. 1152 B = 18 ChaCha blocks, enough for
// a single-account /identity response (~1 KB) with headroom.
pub global MAX_PT_BYTES: u32 = 1152;
pub global MAX_PT_WORDS: u32 = 288;

// Relay attestation sizing. MAX_HOST_LEN bounds the relay-attested host string; MAX_RECORDS bounds
// the s2c TLS records the relay commits to per connection (the relay is key-blind so it commits to
// ALL s2c records: a handful of handshake records + the response). 8 is comfortable for a single
// /identity GET (ServerHello/EncryptedExtensions/Cert/CertVerify/Finished are c2s-direction-independent
// handshake records the relay can't distinguish, + the app-data response).
pub global MAX_HOST_LEN: u32 = 64;
pub global MAX_RECORDS: u32 = 8;

/// Prove the borrower's attested Plaid response decrypts to a credit limit >= MIN, returning the
/// holder-name commitment. Generic over the pinned tier threshold (one VK per tier).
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

    // 1) authenticity: the key-blind relay signed {host, record_commitments, time}; the attested
    //    host is the pinned Plaid host (relay-attested SNI -- the server-identity anchor).
    attestation::verify(att);

    // 2) derive the TLS traffic key/iv and bind them to the handshake transcript (server Finished
    //    MAC). This stops a prover from supplying keys that decrypt the relay's genuine ciphertext to
    //    a forged plaintext: only the real session's secret reproduces the server Finished.
    let (write_key, write_iv) = key_schedule::derive(hs.server_app_secret);
    key_schedule::assert_session(hs, hs.transcript_hash);

    // 3) per-record nonce + compute this record's ciphertext commitment, then assert it is one of the
    //    records the relay attested (binds the decrypted record to the relay-attested host/time).
    let record_nonce = record_layer::nonce(write_iv, rec.seq);
    let ct_commitment = record_layer::commitment(rec);
    attestation::assert_record_member(att, ct_commitment);

    // 4) AEAD tag verify -- authenticates the ciphertext under the derived key (the binding step)
    poly1305::verify_tag(write_key, record_nonce, rec.aad, rec.ciphertext, rec.ct_len, rec.tag);

    // 5) decrypt
    let pt = aead::decrypt(write_key, record_nonce, rec.ciphertext);

    // 6) strip HTTP framing; enforce identity (uncompressed) encoding
    let (body_start, body_len) = http::body(pt, rec.ct_len);

    // 7) credit predicate -> name_commitment (returned as public_inputs[2])
    json::check::<MIN>(pt, body_start, body_len, owner_id, limit_offset, name_offset)
}
