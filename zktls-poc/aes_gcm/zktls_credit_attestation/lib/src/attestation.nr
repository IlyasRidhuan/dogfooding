//! Authenticity anchor (relay-attested SNI) -- Schnorr over Grumpkin with a Poseidon2 challenge.
//!
//! The TRUST ANCHOR is an INDEPENDENT key-blind RELAY's signature -- NOT a prover self-signed key.
//! The relay forwards the TLS byte stream between the prover's browser and the server while holding no
//! TLS keys (it sees only AES-128-GCM ciphertext). As a side effect it:
//!   - records the server host it dialed (the relay-attested SNI);
//!   - for each server->client (s2c) TLS record it relays, computes a per-record commitment Field
//!         rec_commit = Poseidon2([pack_be(aad), pack_be(nonce), pack_be(tag), poseidon2_bytes(ct)])
//!     -- the SAME formula `record_layer_tls12::commitment` (via msg_spec) uses for the decrypted
//!     response record (the relay sees these bytes off the cleartext record framing);
//!   - signs a binding `message: Field` = msg_spec::binding_message(host, record_commitments, time)
//!     with the pinned relay key, using Schnorr-Grumpkin-Poseidon2.
//!
//! This circuit VERIFIES that Schnorr signature (`schnorr::verify_signature`), asserts the
//! relay-attested host is the pinned Plaid host (NON-vacuous: `host` is bound into the signed
//! message), and asserts the response record this circuit decrypted is one of the records the relay
//! saw (membership of this circuit's `ct_commitment` Field in `record_commitments[0..n_records]`).
//!
//! Server identity = relay-attested SNI: content privacy is unconditional (the relay is key-blind),
//! server identity is a small explicit relay trust. NO in-circuit X.509 / certificate verification.
//!
//! MIGRATION NOTE: this replaced an ECDSA-secp256k1 + SHA256-of-ciphertext path. The relay key is now
//! a Grumpkin scalar; its public key is the pinned Grumpkin point below. The message-derivation spec
//! (byte->field packing + Poseidon2 layout) lives in ONE place -- `msg_spec.nr` -- which BOTH this
//! circuit and the TS relay signer (zktls-poc/blind-relay/src/commitment.ts) follow identically.

use crate::{MAX_HOST_LEN, MAX_RECORDS};
use crate::msg_spec;
use schnorr::verify_signature;
use std::embedded_curve_ops::{EmbeddedCurvePoint, EmbeddedCurveScalar};

pub struct RelayAttestation {
    // Schnorr signature (s, e) over `binding_message`. Each scalar is split into 128-bit limbs
    // (lo, hi) -- the EmbeddedCurveScalar shape. The relay's bb (s, e) 32-byte big-endian buffers map
    // as: lo = low 16 bytes (big-endian), hi = high 16 bytes (big-endian).
    pub sig_s_lo: Field,
    pub sig_s_hi: Field,
    pub sig_e_lo: Field,
    pub sig_e_hi: Field,
    pub host: [u8; MAX_HOST_LEN], // server host the relay dialed (zero-padded beyond host_len)
    pub host_len: u32,
    pub record_commitments: [Field; MAX_RECORDS], // per-s2c-record Field commitments (zero-pad slots)
    pub n_records: u32,
    pub time: u64, // unix seconds at relay close
}

// Pinned RELAY (notary) Grumpkin public key -- the key the circuit trusts for "these ciphertext bytes
// transited to <host> at T". PLACEHOLDER below = the Grumpkin pubkey for the DEV private key d = 1,
// i.e. the Grumpkin generator G (a valid on-curve point so the circuit builds & the dev relay signer
// validates end-to-end). Replace BOTH coordinates with the registered relay key before generating a
// real proof. See zktls-poc/blind-relay/src/relay-key.ts (must compute the SAME coordinates from the
// relay private scalar).
global RELAY_PUBKEY_X: Field = 0x0000000000000000000000000000000000000000000000000000000000000001;
global RELAY_PUBKEY_Y: Field = 0x0000000000000002cf135e7506a45d632d270d45f1181294833fc48d823f272c;

// The pinned server host the relay must have dialed (committed in the VK). The relay-attested SNI
// must START WITH this (so `sandbox.plaid.com` matches exactly, and a host:port form like
// `sandbox.plaid.com:443` also matches its prefix).
global PINNED_HOST: str<17> = "sandbox.plaid.com";
global PINNED_HOST_LEN: u32 = 17;

/// Verify the relay attestation (Schnorr-Grumpkin-Poseidon2) and assert the relay-attested host is the
/// pinned Plaid host. The record-membership check is `assert_record_member`, called by the glue once
/// the circuit's `ct_commitment` Field is computed.
pub fn verify(att: RelayAttestation) {
    let message = msg_spec::binding_message(att.host, att.record_commitments, att.time);

    let pk = EmbeddedCurvePoint::new(RELAY_PUBKEY_X, RELAY_PUBKEY_Y);
    let sig = (
        EmbeddedCurveScalar::new(att.sig_s_lo, att.sig_s_hi),
        EmbeddedCurveScalar::new(att.sig_e_lo, att.sig_e_hi),
    );
    assert(verify_signature(pk, sig, message), "relay signature invalid");

    // Relay-attested SNI: the host the relay dialed must START WITH the pinned Plaid host. NON-vacuous
    // because `host` is part of the relay's signed message above (the prover cannot choose it freely).
    assert(att.host_len >= PINNED_HOST_LEN, "relay host too short");
    let pinned = PINNED_HOST.as_bytes();
    for i in 0..PINNED_HOST_LEN {
        assert(att.host[i] == pinned[i], "relay host is not the pinned Plaid host");
    }

    // n_records must be a sane, in-bounds count (at least one record the membership check can hit).
    assert(att.n_records >= 1, "relay attested no records");
    assert(att.n_records <= MAX_RECORDS, "n_records exceeds MAX_RECORDS");

    // Freshness placeholder (mirror the prior design): assert the relay timestamp is set.
    // TODO: real freshness window -- assert `time` within N seconds of a public `now`.
    assert(att.time != 0, "relay timestamp unset");
}

/// Assert the circuit's computed `ct_commitment` Field (for the record it decrypted) equals one of the
/// relay's attested per-record commitments[0..n_records]. Ties "the record I proved over is one the
/// relay actually saw transit to the pinned host." Linear membership over the bounded list.
pub fn assert_record_member(att: RelayAttestation, ct_commitment: Field) {
    let mut found = false;
    for r in 0..MAX_RECORDS {
        if (r as u32) < att.n_records {
            if att.record_commitments[r] == ct_commitment {
                found = true;
            }
        }
    }
    assert(found, "decrypted record not in relay's attested record set");
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

// Membership: the circuit's ct_commitment matches one of the relay's record commitments.
#[test]
fn test_record_member_ok() {
    let mut recs: [Field; MAX_RECORDS] = [0; MAX_RECORDS];
    recs[0] = 11;
    recs[1] = 22;
    recs[2] = 33;
    let att = RelayAttestation {
        sig_s_lo: 0,
        sig_s_hi: 0,
        sig_e_lo: 0,
        sig_e_hi: 0,
        host: [0; MAX_HOST_LEN],
        host_len: 0,
        record_commitments: recs,
        n_records: 3,
        time: 1,
    };
    assert_record_member(att, 22); // matches record 1
}

#[test(should_fail_with = "decrypted record not in relay's attested record set")]
fn test_record_member_absent() {
    let mut recs: [Field; MAX_RECORDS] = [0; MAX_RECORDS];
    recs[0] = 11;
    recs[1] = 22;
    let att = RelayAttestation {
        sig_s_lo: 0,
        sig_s_hi: 0,
        sig_e_lo: 0,
        sig_e_hi: 0,
        host: [0; MAX_HOST_LEN],
        host_len: 0,
        record_commitments: recs,
        n_records: 2,
        time: 1,
    };
    assert_record_member(att, 99); // not present
}

// CROSS-LANGUAGE AGREEMENT vector. Generated by the LOCAL v5 barretenberg Schnorr signer over the
// SHARED message-derivation spec (zktls-poc/blind-relay/scripts/gen_schnorr_vector_v5.mjs). This proves the
// Noir spec (msg_spec.nr) and the TS spec (msg_spec.ts) derive the IDENTICAL message Field, and that
// a foundation-produced Schnorr-Grumpkin-Poseidon2 signature verifies in-circuit. If either side's
// packing/layout drifts, this test fails. (Substitutes for the headless-impossible full proof.)
//
// Inputs (mirrored from the generator): host="sandbox.plaid.com", one record over
//   aad   = [0,0,0,0,0,0,0,1, 0x17,0x03,0x03,0x00,0x20]
//   nonce = [1,2,3,4,5,6,7,8]
//   tag   = [0xa0..0xaf]
//   ct[32]= (i*7+3)&0xff
// time = 1700000000.
#[test]
fn test_schnorr_cross_language_vector() {
    // rebuild the same record bytes the generator used
    let aad: [u8; 13] = [0, 0, 0, 0, 0, 0, 0, 1, 0x17, 0x03, 0x03, 0x00, 0x20];
    let explicit_nonce: [u8; 8] = [1, 2, 3, 4, 5, 6, 7, 8];
    let mut tag: [u8; 16] = [0; 16];
    for i in 0..16 {
        tag[i] = (0xa0 + i) as u8;
    }
    let mut ct: [u8; crate::MAX_PT_BYTES] = [0; crate::MAX_PT_BYTES];
    for i in 0..32 {
        ct[i] = ((i * 7 + 3) & 0xff) as u8;
    }
    let rc0 = msg_spec::record_commitment(aad, explicit_nonce, tag, ct, 32);
    // the Noir-derived per-record commitment MUST equal the TS-derived one
    assert(
        rc0 == 0x0b1760ff3ab3f931a55d0bb28afcf96e665a97ef92a199642dd208566b19a711,
        "rec_commit drift between Noir and TS spec",
    );

    let mut recs: [Field; MAX_RECORDS] = [0; MAX_RECORDS];
    recs[0] = rc0;

    let mut host: [u8; MAX_HOST_LEN] = [0; MAX_HOST_LEN];
    let h = "sandbox.plaid.com".as_bytes();
    for i in 0..17 {
        host[i] = h[i];
    }

    // Noir-derived message Field MUST match the TS-derived one the signature was made over.
    let message = msg_spec::binding_message(host, recs, 1700000000);
    assert(
        message == 0x1e72e3f4e6a5233f86df48830513971ed51d26886c1edbd51fef039d0c5bd109,
        "binding_message drift between Noir and TS spec",
    );

    // The foundation-produced Schnorr signature verifies in-circuit against the pinned dev pubkey.
    let pk = EmbeddedCurvePoint::new(RELAY_PUBKEY_X, RELAY_PUBKEY_Y);
    let sig = (
        EmbeddedCurveScalar::new(
            0x63aa1ce2489bb640006d3ec7e9f006d6,
            0x2c1c806f3f3a21579d9eb17ad69412a7,
        ),
        EmbeddedCurveScalar::new(
            0x2c4276023b1051ff0c50505657f2dcec,
            0x2f8429125f7fcbbbf68cc2cd60c8d7bf,
        ),
    );
    assert(verify_signature(pk, sig, message), "foundation Schnorr sig must verify in-circuit");

    // And the full `verify` path (host pin + membership-ready attestation) accepts it.
    let att = RelayAttestation {
        sig_s_lo: 0x63aa1ce2489bb640006d3ec7e9f006d6,
        sig_s_hi: 0x2c1c806f3f3a21579d9eb17ad69412a7,
        sig_e_lo: 0x2c4276023b1051ff0c50505657f2dcec,
        sig_e_hi: 0x2f8429125f7fcbbbf68cc2cd60c8d7bf,
        host,
        host_len: 17,
        record_commitments: recs,
        n_records: 1,
        time: 1700000000,
    };
    verify(att);
    assert_record_member(att, rc0);
}

#[test(should_fail_with = "decrypted record not in relay's attested record set")]
fn test_record_member_beyond_n_records() {
    // A matching commitment that sits BEYOND n_records must not count (prover can't pad the set).
    let mut recs: [Field; MAX_RECORDS] = [0; MAX_RECORDS];
    recs[0] = 11;
    recs[5] = 77;
    let att = RelayAttestation {
        sig_s_lo: 0,
        sig_s_hi: 0,
        sig_e_lo: 0,
        sig_e_hi: 0,
        host: [0; MAX_HOST_LEN],
        host_len: 0,
        record_commitments: recs,
        n_records: 1, // only record 0 is in-scope
        time: 1,
    };
    assert_record_member(att, 77);
}
