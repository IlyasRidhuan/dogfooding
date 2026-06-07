//! Shared logic for the plaid_credit_check tier circuits.
//!
//! `verify_credit_tier` is GENERIC over the credit-limit threshold, so each tier bin
//! (tier_100 / tier_1000 / tier_10000) is a ~5-line `main` that instantiates it with a
//! different constant. Each bin compiles to its own circuit -> its own `vk_hash`, which is
//! exactly what lets the reputation contract treat them as distinct (but hidden) tiers.
//!
//! Pure Noir. Verifies a Primus HASH attestation (see primus_att_verifier_lib) over a Plaid
//! /identity response and that the attested credit-card limit >= MIN_CREDIT_LIMIT, exposing
//! THREE public inputs: [owner_id, min_credit_limit, name_commitment] (the last is the RETURN).
//!
//! TRUST ANCHOR: the attestor public key, allowed URL, and threshold are committed in the VK.
//! Authorizing a tier's `vk_hash` therefore means exactly "credit limit >= that tier's
//! MIN_CREDIT_LIMIT, attested by THIS attestor, for THIS URL, for the holder committed in
//! public_inputs[2]". Set ATTESTOR_PUBKEY_X/Y to the real registered attestor key for production.

use att_verifier_lib::{parse_decimal, verify_attestation_hashing};
use poseidon::poseidon2::Poseidon2;

// Shapes shared by every tier (the tier bins import these for their `main` signatures).
pub global MAX_URL_LEN: u32 = 128;
pub global MAX_CONTENT_LEN: u32 = 64; // fits the limit (ASCII decimal) AND the holder name
pub global N: u32 = 2; // two attested fields: [credit_limit, name]

// Trusted attestor secp256k1 public key. PLACEHOLDER = the secp256k1 generator G
// (a valid on-curve point so the circuit builds). Replace BOTH coordinates with the
// registered attestor's actual key before generating a real proof.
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

// Generic over the pinned threshold. Each tier bin calls `verify_credit_tier::<MIN>(...)`.
pub fn verify_credit_tier<let MIN_CREDIT_LIMIT: u32>(
    owner_id: Field,
    min_credit_limit: Field,
    hash: [u8; 32],
    signature: [u8; 64],
    request_urls: [BoundedVec<u8, MAX_URL_LEN>; 2],
    data_hashes: [[u8; 32]; N],
    contents: [BoundedVec<u8, MAX_CONTENT_LEN>; N],
) -> Field {
    // owner_id is exposed for the contract to bind to the caller.
    assert(owner_id != 0, "owner_id must be set");
    // Pin the public threshold to the committed constant so public_inputs[1] faithfully
    // reports the bound that was proven.
    assert(
        min_credit_limit as u64 == MIN_CREDIT_LIMIT as u64,
        "min_credit_limit must equal the pinned threshold",
    );

    // Allowed URLs are hardcoded (committed in the VK). The lib takes 3 slots; repeat the one URL.
    let allowed_url: BoundedVec<u8, MAX_URL_LEN> = BoundedVec::from_array(ALLOWED_URL.as_bytes());
    let allowed_urls = [allowed_url, allowed_url, allowed_url];

    // 1) Verify the Primus hash attestation against the PINNED attestor key:
    //    signature + URL allowlist + sha256(contents[i]) == data_hashes[i] for both fields
    //    (contents[0] = credit limit, contents[1] = holder name).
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

    // 2) Prove the attested credit limit clears the pinned threshold.
    let credit_limit = parse_decimal(contents[0]);
    assert(credit_limit >= MIN_CREDIT_LIMIT as u64, "credit limit below threshold");

    // 3) Commit to the attested account-holder name (contents[1]) and return it as a public
    //    output for a future zkPassport name match. The raw name never leaves the circuit.
    let name = contents[1];
    let mut name_input: [Field; MAX_CONTENT_LEN] = [0; MAX_CONTENT_LEN];
    for j in 0..MAX_CONTENT_LEN {
        if j < name.len() {
            name_input[j] = name.storage()[j] as Field;
        }
    }
    Poseidon2::hash(name_input, MAX_CONTENT_LEN)
}
