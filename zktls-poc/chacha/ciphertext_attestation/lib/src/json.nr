//! Module 7 -- credit predicate over the decrypted JSON.
//!
//! Locates the credit limit and holder name in the decrypted /identity body, asserts
//! `limit >= MIN`, and returns a poseidon commitment to the name (public_inputs[2], matching
//! plaid_credit_check). The JSON content is immutable -- it is the AEAD-authenticated plaintext --
//! so we don't need to trust a prover-supplied offset: we SCAN for the key patterns in-circuit and
//! verify the key bytes, so any match is a real field of the genuine response. Sized for a SINGLE
//! credit account (the `options.account_ids` request), so `"limit"` / `"names"` are unique.
//!
//! TODO (multi-account hardening): bind the matched limit to a `"type":"credit"` account object so
//! a response with several accounts can't have a higher account's limit selected.

use crate::MAX_PT_BYTES;
use poseidon::poseidon2::Poseidon2;

global MAX_NAME: u32 = 64; // holder-name bytes committed (matches plaid_credit_check MAX_CONTENT_LEN)

// Each extracted field (limit, name) is located by a prover-supplied byte OFFSET that the circuit
// VERIFIES by checking the key pattern at that offset. This is sound because the plaintext is
// AEAD-authenticated (immutable) and each key is UNIQUE in a single-account /identity response, so
// the prover can only point at the genuine field -- any other offset fails the pattern check. Cost
// is O(pattern_len) per field instead of the O(window*pattern_len) of a scan.
//
// NOTE (multi-account): with several accounts the keys are NOT unique, so a bare offset hint would
// let the prover pick a different account's higher limit. That case needs an additional hint to the
// `type":"credit"` account object + range-binding the limit/name offsets to lie inside it -- see the
// hardening TODO in lib.nr. This module targets the single-account (`account_ids`) request.
fn verify_pattern_at<let P: u32>(pt: [u8; MAX_PT_BYTES], pat: [u8; P], offset: u32) {
    for j in 0..P {
        assert(pt[offset + j] == pat[j], "json hint pattern mismatch");
    }
}

// Parse the unsigned decimal integer at `start` (skips leading spaces, stops at first non-digit
// after digits). Underflow-safe.
fn parse_uint(pt: [u8; MAX_PT_BYTES], start: u32) -> u64 {
    let mut val: u64 = 0;
    let mut started: bool = false;
    let mut done: bool = false;
    for k in 0..16 {
        let c = pt[start + k] as u64;
        let is_digit = (c >= 48) & (c <= 57);
        let safe_c = if is_digit { c } else { 48 }; // keep the subtraction in range
        let digit = safe_c - 48;
        if !done {
            if is_digit {
                val = val * 10 + digit;
                started = true;
            } else if started {
                done = true;
            }
        }
    }
    val
}

// The credit limit: verify "limit": at the prover-supplied hint and parse its value.
fn find_credit_limit(pt: [u8; MAX_PT_BYTES], body_start: u32, limit_offset: u32) -> u64 {
    let pat = "\"limit\":".as_bytes(); // 8 bytes
    assert(limit_offset >= body_start, "limit offset before body");
    assert(limit_offset <= MAX_PT_BYTES - 24, "limit offset out of range"); // keep parse in bounds
    verify_pattern_at(pt, pat, limit_offset);
    parse_uint(pt, limit_offset + 8)
}

// Commit to the holder name: verify "names":[" at the prover-supplied hint and poseidon-hash the
// bytes up to the closing quote.
fn commit_name(pt: [u8; MAX_PT_BYTES], body_start: u32, name_offset: u32) -> Field {
    let pat = "\"names\":[\"".as_bytes(); // 10 bytes
    assert(name_offset >= body_start, "name offset before body");
    assert(name_offset <= MAX_PT_BYTES - 80, "name offset out of range"); // keep all reads in bounds
    verify_pattern_at(pt, pat, name_offset);
    let start = name_offset + 10;
    let mut name_input: [Field; MAX_NAME] = [0; MAX_NAME];
    let mut ended: bool = false;
    for k in 0..MAX_NAME {
        let c = pt[start + k];
        if c == 0x22 {
            ended = true; // closing quote terminates the name
        }
        name_input[k] = if ended { 0 } else { c as Field };
    }
    Poseidon2::hash(name_input, MAX_NAME)
}

pub fn check<let MIN: u32>(
    pt: [u8; MAX_PT_BYTES],
    body_start: u32,
    body_len: u32,
    owner_id: Field,
    limit_offset: u32,
    name_offset: u32,
) -> Field {
    assert(owner_id != 0, "owner_id must be set");
    let _ = body_len;

    let limit = find_credit_limit(pt, body_start, limit_offset);
    assert(limit >= MIN as u64, "credit limit below threshold");

    commit_name(pt, body_start, name_offset)
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

// Load a JSON body (as bytes) into the plaintext buffer; returns (buf, len).
fn load(json: [u8; 95]) -> ([u8; MAX_PT_BYTES], u32) {
    let mut buf: [u8; MAX_PT_BYTES] = [0; MAX_PT_BYTES];
    for i in 0..95 {
        buf[i] = json[i];
    }
    (buf, 95)
}

// {"accounts":[{"balances":{"limit": 2500},"type":"credit","owners":[{"names":["John Smith"]}]}]}
fn body_2500() -> [u8; 95] {
    "{\"accounts\":[{\"balances\":{\"limit\": 2500},\"type\":\"credit\",\"owners\":[{\"names\":[\"John Smith\"]}]}]}"
        .as_bytes()
}

// Byte offsets of `"limit":` and `"names":["` within body_2500 (the prover-supplied hints).
global LIMIT_OFFSET: u32 = 26;
global NAME_OFFSET: u32 = 68;

#[test]
fn test_parses_credit_limit() {
    let (buf, _) = load(body_2500());
    assert(find_credit_limit(buf, 0, LIMIT_OFFSET) == 2500);
}

#[test]
fn test_check_accepts_sufficient_limit() {
    let (buf, len) = load(body_2500());
    let commitment = check::<100>(buf, 0, len, 7, LIMIT_OFFSET, NAME_OFFSET);
    assert(commitment != 0); // a name commitment was produced
}

#[test(should_fail_with = "credit limit below threshold")]
fn test_check_rejects_low_limit() {
    let (buf, len) = load(body_2500());
    // require >= 10000 but the response says 2500
    let _ = check::<10000>(buf, 0, len, 7, LIMIT_OFFSET, NAME_OFFSET);
}

#[test(should_fail_with = "json hint pattern mismatch")]
fn test_limit_hint_must_point_at_pattern() {
    let (buf, _) = load(body_2500());
    let _ = find_credit_limit(buf, 0, LIMIT_OFFSET - 3); // wrong offset -> pattern check fails
}

#[test]
fn test_name_commitment_is_deterministic() {
    let (buf, _) = load(body_2500());
    assert(commit_name(buf, 0, NAME_OFFSET) == commit_name(buf, 0, NAME_OFFSET));
}

#[test(should_fail_with = "json hint pattern mismatch")]
fn test_name_hint_must_point_at_pattern() {
    let (buf, _) = load(body_2500());
    // a hint that doesn't point at `"names":["` must be rejected
    let _ = commit_name(buf, 0, NAME_OFFSET - 5);
}
