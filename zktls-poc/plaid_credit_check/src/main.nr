//! Standalone "inner" circuit: plaid_credit_check (PINNED policy).
//!
//! Pure Noir. Verifies a Primus HASH attestation (see primus_att_verifier_lib) over a Plaid
//! /identity response and that the attested credit-card limit >= MIN_CREDIT_LIMIT,
//! exposing THREE public inputs: [owner_id, min_credit_limit, name_commitment].
//! Proven with bb (UltraHonk ZK, `-t noir-recursive`); the proof is recursively verified
//! by reputation's `verify_attestation` (`verify_honk_proof`).
//!
//! name_commitment = Poseidon2 hash of the attested account-holder name. The name is a
//! PRIVATE witness, bound into the attestation (sha256 + signature), and committed so it
//! can later be matched against a zkPassport-provided name WITHOUT revealing it on-chain.
//! It is exposed as a public RETURN value, so the prover never supplies (or could forge)
//! it - the circuit derives it from the attested name.
//!
//! TRUST ANCHOR: the attestor public key, allowed URL, and threshold are HARDCODED
//! constants here, so the verification key commits to the entire policy. The authorized
//! `vk_hash` in the reputation contract therefore means exactly "credit limit >=
//! MIN_CREDIT_LIMIT, attested by THIS attestor, for THIS URL, for the holder whose name
//! commits to public_inputs[2]". The borrower controls only owner_id + the private witness.
//!
//! To target a real attestor: set ATTESTOR_PUBKEY_X/Y to the registered Primus attestor
//! key (and re-derive the VK hash). If the attestor key rotates, this pin breaks - that's
//! the case for an on-chain registry mirror instead (see README).

use att_verifier_lib::{parse_decimal, verify_attestation_hashing};
use poseidon::poseidon2::Poseidon2;

global MAX_URL_LEN: u32 = 128;
global MAX_CONTENT_LEN: u32 = 64; // fits the limit (ASCII decimal) AND the holder name
global N: u32 = 2; // two pinned attested fields: [credit_limit, name]

// ---- PINNED POLICY (committed in the VK) ----
global MIN_CREDIT_LIMIT: u64 = 1000;
// Trusted attestor secp256k1 public key. PLACEHOLDER = the secp256k1 generator G
// (a valid on-curve point so the circuit builds). Replace BOTH coordinates with
// the registered attestor's actual key before generating a real proof.
global ATTESTOR_PUBKEY_X: [u8; 32] = [
    0x79, 0xbe, 0x66, 0x7e, 0xf9, 0xdc, 0xbb, 0xac, 0x55, 0xa0, 0x62, 0x95, 0xce, 0x87, 0x0b, 0x07,
    0x02, 0x9b, 0xfc, 0xdb, 0x2d, 0xce, 0x28, 0xd9, 0x59, 0xf2, 0x81, 0x5b, 0x16, 0xf8, 0x17, 0x98,
];
global ATTESTOR_PUBKEY_Y: [u8; 32] = [
    0x48, 0x3a, 0xda, 0x77, 0x26, 0xa3, 0xc4, 0x65, 0x5d, 0xa4, 0xfb, 0xfc, 0x0e, 0x11, 0x08, 0xa8,
    0xfd, 0x17, 0xb4, 0x48, 0xa6, 0x85, 0x54, 0x19, 0x9c, 0x47, 0xd0, 0x8f, 0xfb, 0x10, 0xd4, 0xb8,
];
// The single allowed data-source URL the attestation's request must start with.
global ALLOWED_URL: str<25> = "https://sandbox.plaid.com";

fn main(
    // ---- public inputs (exactly 3; order = [owner_id, min_credit_limit, name_commitment]).
    //      name_commitment is the public RETURN value below. ----
    owner_id: pub Field,
    min_credit_limit: pub Field,
    // ---- private witness: per-attestation data + the credit limit + the holder name ----
    hash: [u8; 32],
    signature: [u8; 64],
    request_urls: [BoundedVec<u8, MAX_URL_LEN>; 2],
    data_hashes: [[u8; 32]; N],
    contents: [BoundedVec<u8, MAX_CONTENT_LEN>; N],
) -> pub Field {
    // owner_id is exposed for the contract to bind to the caller (identity binding
    // beyond name_commitment is out of scope here).
    assert(owner_id != 0, "owner_id must be set");
    // Pin the public threshold to the committed constant so public_inputs[1]
    // faithfully reports the bound that was proven.
    assert(
        min_credit_limit as u64 == MIN_CREDIT_LIMIT,
        "min_credit_limit must equal the pinned threshold",
    );

    // Allowed URLs are hardcoded (committed in the VK), so a prover cannot attest
    // from a URL they control. The lib takes 3 slots; we repeat the one URL.
    let allowed_url: BoundedVec<u8, MAX_URL_LEN> = BoundedVec::from_array(ALLOWED_URL.as_bytes());
    let allowed_urls = [allowed_url, allowed_url, allowed_url];

    // 1) Verify the Primus hash attestation against the PINNED attestor key:
    //    signature + URL allowlist + sha256(contents[i]) == data_hashes[i] for both
    //    attested fields (contents[0] = credit limit, contents[1] = holder name).
    let _matches = verify_attestation_hashing(
        ATTESTOR_PUBKEY_X,
        ATTESTOR_PUBKEY_Y,
        hash,
        signature,
        request_urls,
        allowed_urls,
        data_hashes,
        contents,
    );

    // 2) Prove the attested credit limit clears the pinned threshold. contents[0] is bound
    //    to the signed attestation by the sha256 check above, so this is the real attested
    //    figure; only the boolean result is enforced.
    let credit_limit = parse_decimal(contents[0]);
    assert(credit_limit >= MIN_CREDIT_LIMIT, "credit limit below threshold");

    // 3) Commit to the attested account-holder name (contents[1]) and expose it as a public
    //    output, so it can later be matched against a zkPassport-provided name commitment.
    //    The raw name never leaves the circuit. Commitment = Poseidon2 over the name bytes
    //    as Fields, padded to MAX_CONTENT_LEN (deterministic for a canonical name; a verifier
    //    matching against zkPassport must pad+hash identically). Mirrors how the lib hashes URLs.
    let name = contents[1];
    let mut name_input: [Field; MAX_CONTENT_LEN] = [0; MAX_CONTENT_LEN];
    for j in 0..MAX_CONTENT_LEN {
        if j < name.len() {
            name_input[j] = name.storage()[j] as Field;
        }
    }
    Poseidon2::hash(name_input, MAX_CONTENT_LEN)
}
