//! Authenticity anchor (relay-attested SNI).
//!
//! The TRUST ANCHOR is an INDEPENDENT key-blind RELAY's secp256k1 signature -- NOT a prover
//! self-signed key. The relay forwards the TLS byte stream between the prover's browser and the
//! server while holding no keys (it sees only ChaCha20-Poly1305 ciphertext). As a side effect it:
//!   - records the server host it dialed (the relay-attested SNI);
//!   - for each server->client (s2c) TLS record it relays, computes a per-record commitment
//!         rec_commit = SHA256( header[5] || tag[16] || SHA256(ciphertext) )
//!     -- the SAME formula `record_layer::assert_commitment` uses for the decrypted response record
//!     (ciphertext = fragment minus the trailing 16 tag bytes; the relay sees these bytes);
//!   - signs a binding over { host, record_commitments, time } with the pinned relay key.
//!
//! This circuit VERIFIES that relay signature, asserts the relay-attested host is the pinned Plaid
//! host (a NON-vacuous server-identity check, because `host` is bound into the relay's signature --
//! it is not a prover-chosen witness), and asserts the response record this circuit decrypted is one
//! of the records the relay saw going to that host (membership of the circuit's `ct_commitment` in
//! the relay's `record_commitments[0..n_records]`).
//!
//! Server identity = relay-attested SNI (see zktls-poc/blind-relay/README.md): content privacy is
//! unconditional (the relay is key-blind), server identity is a small explicit relay trust. We do
//! NOT do in-circuit X.509 / certificate verification.

use crate::{MAX_HOST_LEN, MAX_RECORDS};
use sha256::sha256_var;

pub struct RelayAttestation {
    pub signature: [u8; 64], // relay secp256k1 signature over `binding_hash`
    pub host: [u8; MAX_HOST_LEN], // server host the relay dialed (zero-padded beyond host_len)
    pub host_len: u32,
    pub record_commitments: [[u8; 32]; MAX_RECORDS], // per-s2c-record commitments (zero-padded beyond n_records)
    pub n_records: u32,
    pub time: u64, // unix seconds at relay close
}

// Pinned RELAY (notary) secp256k1 public key -- the key the circuit trusts for "these ciphertext
// bytes transited to <host> at T". PLACEHOLDER below = the secp256k1 generator G (a valid on-curve
// point so the circuit builds & the synthetic d=1 relay signer validates end-to-end). Replace BOTH
// coordinates with the registered relay key before generating a real proof. See
// zktls-poc/blind-relay/src/relay-key.ts for the relay-side key (must match these coordinates).
global RELAY_PUBKEY_X: [u8; 32] = [
    0x79, 0xbe, 0x66, 0x7e, 0xf9, 0xdc, 0xbb, 0xac, 0x55, 0xa0, 0x62, 0x95, 0xce, 0x87, 0x0b, 0x07,
    0x02, 0x9b, 0xfc, 0xdb, 0x2d, 0xce, 0x28, 0xd9, 0x59, 0xf2, 0x81, 0x5b, 0x16, 0xf8, 0x17, 0x98,
];
global RELAY_PUBKEY_Y: [u8; 32] = [
    0x48, 0x3a, 0xda, 0x77, 0x26, 0xa3, 0xc4, 0x65, 0x5d, 0xa4, 0xfb, 0xfc, 0x0e, 0x11, 0x08, 0xa8,
    0xfd, 0x17, 0xb4, 0x48, 0xa6, 0x85, 0x54, 0x19, 0x9c, 0x47, 0xd0, 0x8f, 0xfb, 0x10, 0xd4, 0xb8,
];

// The pinned server host the relay must have dialed (committed in the VK). The relay-attested SNI
// must START WITH this (so `sandbox.plaid.com` matches `sandbox.plaid.com` exactly, and a
// host:port form like `sandbox.plaid.com:443` also matches its prefix).
global PINNED_HOST: str<17> = "sandbox.plaid.com";
global PINNED_HOST_LEN: u32 = 17;

// Fixed signing preimage layout (so the in-circuit SHA-256 has a constant length):
//   host[MAX_HOST_LEN] || record_commitments[MAX_RECORDS * 32] || le64(time)
// The relay builds the SAME fixed buffer (host zero-padded, unused record slots zero).
global PREIMAGE_LEN: u32 = MAX_HOST_LEN + MAX_RECORDS * 32 + 8;

fn binding_hash(att: RelayAttestation) -> [u8; 32] {
    let mut pre: [u8; PREIMAGE_LEN] = [0; PREIMAGE_LEN];
    for i in 0..MAX_HOST_LEN {
        pre[i] = att.host[i];
    }
    for r in 0..MAX_RECORDS {
        for i in 0..32 {
            pre[MAX_HOST_LEN + r * 32 + i] = att.record_commitments[r][i];
        }
    }
    let base = MAX_HOST_LEN + MAX_RECORDS * 32;
    for i in 0..8 {
        pre[base + i] = ((att.time >> ((8 * i) as u64)) & 0xff) as u8;
    }
    sha256_var(pre, PREIMAGE_LEN)
}

/// Verify the relay attestation and assert the relay-attested host is the pinned Plaid host.
/// Returns nothing; the record-membership check (binding the decrypted record to this attestation)
/// is done by `assert_record_member`, called by the glue once `ct_commitment` is computed.
pub fn verify(att: RelayAttestation) {
    let h = binding_hash(att);
    assert(
        std::ecdsa_secp256k1::verify_signature(
            RELAY_PUBKEY_X,
            RELAY_PUBKEY_Y,
            att.signature,
            h,
        ),
        "relay signature invalid",
    );

    // Relay-attested SNI: the host the relay dialed must START WITH the pinned Plaid host. This is
    // the meaningful server-identity check -- NON-vacuous because `host` is part of the relay's
    // signed preimage above (the prover cannot choose it freely).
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

/// Assert the circuit's computed `ct_commitment` (for the record it decrypted) equals one of the
/// relay's attested per-record commitments[0..n_records]. This ties "the record I proved over is one
/// the relay actually saw transit to the pinned host." Linear membership over the bounded list.
pub fn assert_record_member(att: RelayAttestation, ct_commitment: [u8; 32]) {
    let mut found = false;
    for r in 0..MAX_RECORDS {
        if (r as u32) < att.n_records {
            let mut eq = true;
            for i in 0..32 {
                if att.record_commitments[r][i] != ct_commitment[i] {
                    eq = false;
                }
            }
            if eq {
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
    let mut recs: [[u8; 32]; MAX_RECORDS] = [[0; 32]; MAX_RECORDS];
    recs[0] = [1; 32];
    recs[1] = [2; 32];
    recs[2] = [3; 32];
    let att = RelayAttestation {
        signature: [0; 64],
        host: [0; MAX_HOST_LEN],
        host_len: 0,
        record_commitments: recs,
        n_records: 3,
        time: 1,
    };
    assert_record_member(att, [2; 32]); // matches record 1
}

#[test(should_fail_with = "decrypted record not in relay's attested record set")]
fn test_record_member_absent() {
    let mut recs: [[u8; 32]; MAX_RECORDS] = [[0; 32]; MAX_RECORDS];
    recs[0] = [1; 32];
    recs[1] = [2; 32];
    let att = RelayAttestation {
        signature: [0; 64],
        host: [0; MAX_HOST_LEN],
        host_len: 0,
        record_commitments: recs,
        n_records: 2,
        time: 1,
    };
    assert_record_member(att, [9; 32]); // not present
}

#[test(should_fail_with = "decrypted record not in relay's attested record set")]
fn test_record_member_beyond_n_records() {
    // A matching commitment that sits BEYOND n_records must not count (prover can't pad the set).
    let mut recs: [[u8; 32]; MAX_RECORDS] = [[0; 32]; MAX_RECORDS];
    recs[0] = [1; 32];
    recs[5] = [7; 32];
    let att = RelayAttestation {
        signature: [0; 64],
        host: [0; MAX_HOST_LEN],
        host_len: 0,
        record_commitments: recs,
        n_records: 1, // only record 0 is in-scope
        time: 1,
    };
    assert_record_member(att, [7; 32]);
}
