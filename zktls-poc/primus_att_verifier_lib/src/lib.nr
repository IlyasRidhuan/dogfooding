//! Primus zkTLS attestation verifier -- HASH and COMMITMENT paths, ported to
//! Aztec 4.3.0 (nargo 1.0.0-beta.21).
//!
//! Ported from primus-labs/zktls-verification-noir (targets 4.2.0-aztecnr-rc.2).
//! Changes vs. the original:
//!   - poseidon/sha256 bumped v0.2.x -> v0.3.0 (beta.21 compatible).
//!   - `sha256_var(.., len as u64)` -> `len as u32` (v0.3.0 signature).
//!   - added `parse_decimal` for the score-threshold use case.
//!   - commitment path ported faithfully from upstream and re-built for beta.21
//!     against the CURRENT `std::embedded_curve_ops` API (`verify_attestation_comm`,
//!     `verify_commitment_group`). Matches upstream: single Grumpkin G + a caller-
//!     supplied generator H, content pre-chunked into Fields, ECDSA over `hash`, and a
//!     batched-MSM group equality check.

use poseidon::poseidon2::Poseidon2;
use sha256::sha256_var;
use std::embedded_curve_ops::{EmbeddedCurvePoint, EmbeddedCurveScalar, multi_scalar_mul};

// -----------------------------------------------------------------------------
// Internal helpers
// -----------------------------------------------------------------------------

// Verifies the secp256k1 signature and checks that each request URL starts with
// one of the allowed URLs. Returns the Poseidon2 hash of each matched allowed URL.
fn verify_sig_and_urls<let MAX_URL_LEN: u32, let NUM_REQUEST_URLS: u32, let NUM_ALLOWED_URLS: u32>(
    public_key_x: [u8; 32],
    public_key_y: [u8; 32],
    hash: [u8; 32],
    signature: [u8; 64],
    request_urls: [BoundedVec<u8, MAX_URL_LEN>; NUM_REQUEST_URLS],
    allowed_urls: [BoundedVec<u8, MAX_URL_LEN>; NUM_ALLOWED_URLS],
) -> [Field; NUM_REQUEST_URLS] {
    assert(std::ecdsa_secp256k1::verify_signature(public_key_x, public_key_y, signature, hash));

    let mut allowed_url_matches: [Field; NUM_REQUEST_URLS] = [0; NUM_REQUEST_URLS];
    for i in 0..NUM_REQUEST_URLS {
        // Safety: find the allowed_url index unconstrained, then constrain it.
        let (found, url_index) = unsafe { get_allowed_url_index(request_urls[i], allowed_urls) };
        assert(found == true, "No allowed URL matches the request URL");
        let allowed_url = allowed_urls[url_index];
        for j in 0..MAX_URL_LEN {
            if j < allowed_url.len() {
                assert_eq(request_urls[i].storage()[j], allowed_url.storage()[j], "URL check failed");
            }
        }
        let mut hash_input: [Field; MAX_URL_LEN] = [0; MAX_URL_LEN];
        for j in 0..MAX_URL_LEN {
            if j < allowed_url.len() {
                hash_input[j] = allowed_url.storage()[j] as Field;
            }
        }
        allowed_url_matches[i] = Poseidon2::hash(hash_input, MAX_URL_LEN);
    }
    allowed_url_matches
}

// -----------------------------------------------------------------------------
// Public API - hash-based
// -----------------------------------------------------------------------------

// N = number of responseResolves. Verifies sha256(contents[i]) == data_hashes[i] for each i.
// NUM_REQUEST_URLS / NUM_ALLOWED_URLS are fixed at 2 / 3 to match att_verifier_parsing's
// output for the hashing path.
pub fn verify_attestation_hashing<let MAX_URL_LEN: u32, let N: u32, let MAX_CONTENT_LEN: u32>(
    public_key_x: [u8; 32],
    public_key_y: [u8; 32],
    hash: [u8; 32],
    signature: [u8; 64],
    request_urls: [BoundedVec<u8, MAX_URL_LEN>; 2],
    allowed_urls: [BoundedVec<u8, MAX_URL_LEN>; 3],
    data_hashes: [[u8; 32]; N],
    contents: [BoundedVec<u8, MAX_CONTENT_LEN>; N],
) -> [Field; 2] {
    let allowed_url_matches = verify_sig_and_urls(
        public_key_x, public_key_y, hash, signature, request_urls, allowed_urls
    );

    // Bind the signature to the attested data: the attestor signs sha256(data_hashes
    // concatenated), so recompute that here and require it equals the signed `hash`. Combined
    // with the sha256(contents)==data_hashes checks below, this chains
    // signature -> hash -> data_hashes -> contents, so a prover cannot substitute the values.
    let mut signed_preimage: [u8; N * 32] = [0; N * 32];
    for i in 0..N {
        for j in 0..32 {
            signed_preimage[i * 32 + j] = data_hashes[i][j];
        }
    }
    assert(
        sha256_var(signed_preimage, N * 32) == hash,
        "signed hash does not commit to the attested data",
    );

    for i in 0..N {
        let computed = sha256_var(contents[i].storage(), contents[i].len() as u32);
        assert(computed == data_hashes[i]);
    }
    allowed_url_matches
}

// Parses an ASCII decimal string (an attested numeric field, e.g. a payslip
// amount) into a u64. Asserts every used byte is a digit. Cost scales with
// MAX_CONTENT_LEN, so keep the queried field tiny.
pub fn parse_decimal<let MAX_CONTENT_LEN: u32>(content: BoundedVec<u8, MAX_CONTENT_LEN>) -> u64 {
    let mut acc: u64 = 0;
    for j in 0..MAX_CONTENT_LEN {
        if j < content.len() {
            let b = content.storage()[j];
            assert((b >= 48) & (b <= 57), "non-digit byte in numeric field");
            acc = acc * 10 + (b - 48) as u64;
        }
    }
    acc
}

// -----------------------------------------------------------------------------
// Public API - commitment-based (Pedersen on the embedded curve / Grumpkin)
// -----------------------------------------------------------------------------
//
// Faithful port of the upstream commitment path (primus-labs/zktls-verification-noir).
// Counterpart to the hash path: instead of sha256(content) == data_hash, each attested
// field-chunk is opened as a Pedersen commitment the attestor produced:
//
//     com = msg_chunk * G + rnd * H
//
// where G = the Grumpkin generator (`EmbeddedCurvePoint::generator()`), H is a Primus
// generator supplied by the caller, msg_chunk is the content pre-encoded into a Field
// (chunked by the caller), and rnd is the per-chunk blinding. The blinding makes the
// commitment HIDING, so low-entropy fields cannot be brute-forced from the commitment --
// the advantage over the hash path, whose sha256(value) is reversible for small inputs.
//
// Attested data arrives grouped per responseResolve (NUM_RESPONSE_RESOLVE groups, up to
// MAX_COMMS chunks each). Each group is checked with ONE batched MSM equality, and the
// groups are kept separate to stop cross-keyName swap attacks.
//
// As in upstream, the ECDSA signature is over `hash` and is NOT cryptographically tied to
// the commitments (the same soundness gap as the hash path); a production attestor's signed
// message must commit to the data hashes/commitments.

// Verifies one group of commitments: asserts sum_i (msg_i*G + rnd_i*H) == sum_i com_i,
// batched as a single multi-scalar-mul equality.
fn verify_commitment_group<let N: u32>(
    coms: BoundedVec<EmbeddedCurvePoint, N>,
    rnds: BoundedVec<Field, N>,
    msgs_chunks: BoundedVec<Field, N>,
    H: EmbeddedCurvePoint,
) {
    let G = EmbeddedCurvePoint::generator();
    let inf = EmbeddedCurvePoint::point_at_infinity();
    let zero_scalar = EmbeddedCurveScalar { lo: 0, hi: 0 };
    let one_scalar = EmbeddedCurveScalar { lo: 1, hi: 0 };
    let mut lhs_points: [EmbeddedCurvePoint; 2 * N] = [inf; 2 * N];
    let mut lhs_scalars: [EmbeddedCurveScalar; 2 * N] = [zero_scalar; 2 * N];
    let mut com_points: [EmbeddedCurvePoint; N] = [inf; N];
    let mut com_scalars: [EmbeddedCurveScalar; N] = [zero_scalar; N];

    for i in 0..N {
        if i < coms.len() {
            lhs_points[2 * i] = G;
            lhs_points[2 * i + 1] = H;
            lhs_scalars[2 * i] = EmbeddedCurveScalar::from_field(msgs_chunks.get(i));
            lhs_scalars[2 * i + 1] = EmbeddedCurveScalar::from_field(rnds.get(i));
            com_points[i] = coms.get(i);
            com_scalars[i] = one_scalar;
        }
    }

    assert(
        multi_scalar_mul(lhs_points, lhs_scalars) == multi_scalar_mul(com_points, com_scalars),
        "Commitment verification failed",
    );
}

// Commitment-path analog of verify_attestation_hashing: verifies the attestor signature +
// URL allowlist, then opens each responseResolve group of Pedersen commitments.
pub fn verify_attestation_comm<let MAX_URL_LEN: u32, let NUM_REQUEST_URLS: u32, let NUM_ALLOWED_URLS: u32, let MAX_COMMS: u32, let NUM_RESPONSE_RESOLVE: u32>(
    public_key_x: [u8; 32],
    public_key_y: [u8; 32],
    hash: [u8; 32],
    signature: [u8; 64],
    request_urls: [BoundedVec<u8, MAX_URL_LEN>; NUM_REQUEST_URLS],
    allowed_urls: [BoundedVec<u8, MAX_URL_LEN>; NUM_ALLOWED_URLS],
    coms_per_group: [BoundedVec<EmbeddedCurvePoint, MAX_COMMS>; NUM_RESPONSE_RESOLVE],
    rnds_per_group: [BoundedVec<Field, MAX_COMMS>; NUM_RESPONSE_RESOLVE],
    msgs_chunks_per_group: [BoundedVec<Field, MAX_COMMS>; NUM_RESPONSE_RESOLVE],
    H: EmbeddedCurvePoint,
) -> [Field; NUM_REQUEST_URLS] {
    let allowed_url_matches =
        verify_sig_and_urls(public_key_x, public_key_y, hash, signature, request_urls, allowed_urls);
    for i in 0..NUM_RESPONSE_RESOLVE {
        verify_commitment_group(coms_per_group[i], rnds_per_group[i], msgs_chunks_per_group[i], H);
    }
    allowed_url_matches
}

// -----------------------------------------------------------------------------
// Unconstrained URL helpers
// -----------------------------------------------------------------------------

unconstrained fn starts_with<let MAX_URL_LEN: u32>(
    haystack: BoundedVec<u8, MAX_URL_LEN>,
    needle: BoundedVec<u8, MAX_URL_LEN>,
) -> bool {
    let needle_length = needle.len();
    assert(needle_length > 0, "needle length of size 0 not supported");
    assert(haystack.len() > needle_length, "haystack shorter than needle");

    let mut matched = true;
    for j in 0..needle_length {
        if haystack.get(j) != needle.get(j) {
            matched = false;
            break;
        }
    }
    matched
}

unconstrained fn get_allowed_url_index<let MAX_URL_LEN: u32, let NUM_ALLOWED_URLS: u32>(
    request_url: BoundedVec<u8, MAX_URL_LEN>,
    allowed_urls: [BoundedVec<u8, MAX_URL_LEN>; NUM_ALLOWED_URLS],
) -> (bool, u32) {
    let mut found = false;
    let mut index: u32 = 3050913689; // sentinel for "not found"
    for i in 0..allowed_urls.len() {
        let allowed_url = allowed_urls[i];
        if (allowed_url.len() <= request_url.len()) {
            let result = starts_with(request_url, allowed_url);
            if result & !found {
                found = true;
                index = i;
            }
        }
    }
    (found, index)
}
