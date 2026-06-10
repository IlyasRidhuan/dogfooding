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
global MAX_WS: u32 = 16; // bounded whitespace skip between a key/punctuation and its value

// True for ASCII whitespace tolerated in pretty-printed JSON: space, tab, LF, CR.
fn is_ws(c: u8) -> bool {
    (c == 0x20) | (c == 0x09) | (c == 0x0a) | (c == 0x0d)
}

// Bounded-skip whitespace starting at `start`; returns the index of the first non-whitespace byte
// (or start + MAX_WS if the run is longer than the cap). Circuit-safe (fixed iteration count).
fn skip_ws(pt: [u8; MAX_PT_BYTES], start: u32) -> u32 {
    let mut idx = start;
    let mut done = false;
    for k in 0..MAX_WS {
        let c = pt[start + k];
        if !done {
            if is_ws(c) {
                idx = start + k + 1;
            } else {
                done = true;
            }
        }
    }
    idx
}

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

// The credit limit: verify "limit": at the prover-supplied hint, skip whitespace, parse its value.
// Pretty-printed Plaid emits `"limit": 2500` (a space before the digits), so we bounded-skip
// whitespace after the key before reading digits.
fn find_credit_limit(pt: [u8; MAX_PT_BYTES], body_start: u32, limit_offset: u32) -> u64 {
    let pat = "\"limit\":".as_bytes(); // 8 bytes
    assert(limit_offset >= body_start, "limit offset before body");
    // worst case read: 8 (key) + MAX_WS (ws) + 16 (digits) bytes forward from the offset.
    assert(limit_offset <= MAX_PT_BYTES - (8 + MAX_WS + 16), "limit offset out of range");
    verify_pattern_at(pt, pat, limit_offset);
    let val_start = skip_ws(pt, limit_offset + 8);
    parse_uint(pt, val_start)
}

// Commit to the holder name: verify the "names": KEY at the prover-supplied hint, then tolerate
// arbitrary whitespace before `[`, before the opening `"`, and poseidon-hash the bytes up to the
// closing quote. Pretty-printed Plaid emits `"names": [` then a newline + indentation then `"NAME"`.
fn commit_name(pt: [u8; MAX_PT_BYTES], body_start: u32, name_offset: u32) -> Field {
    let pat = "\"names\":".as_bytes(); // 8 bytes (the KEY only; punctuation/whitespace follows)
    assert(name_offset >= body_start, "name offset before body");
    // worst case read: 8 (key) + MAX_WS ([ skip) + 1 ([) + MAX_WS (" skip) + 1 (") + MAX_NAME (name).
    assert(
        name_offset <= MAX_PT_BYTES - (8 + MAX_WS + 1 + MAX_WS + 1 + MAX_NAME),
        "name offset out of range",
    );
    verify_pattern_at(pt, pat, name_offset);
    // "names": <ws> [ <ws> "
    let after_bracket = skip_ws(pt, name_offset + 8);
    assert(pt[after_bracket] == 0x5b, "json hint pattern mismatch"); // '['
    let after_quote = skip_ws(pt, after_bracket + 1);
    assert(pt[after_quote] == 0x22, "json hint pattern mismatch"); // '"'
    let start = after_quote + 1;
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

use crate::aead_gcm::{W1_BYTES, W2_END_BYTES, W2_START_BYTES};

// REAL-LAYOUT fixture. A genuine single-account Plaid /identity/get response places `"limit":` deep
// in the body (~block 41) and `"names":` far past it (~block 87), with a large gap of other account
// fields in between -- exactly the layout the two decrypt windows target. We reproduce that spacing so
// the json tests exercise the SAME offsets the circuit decrypts (window 1 covers limit, window 2 covers
// the name) and the in-window assertions below check the offsets fall in the right windows.
//
// We don't need byte-accurate Plaid JSON for the predicate (verify_pattern_at only checks the key bytes
// at the hint, and the value/name are parsed forward from there), so we splice the two field snippets
// into a zero-filled buffer at the real offsets and fill the surrounding bytes with a benign filler.
global LIMIT_OFFSET: u32 = 657; // block 41, byte 657 -- inside window 1 [0, W1*16=768)
global NAME_OFFSET: u32 = 1392; // block 87, byte 1392 -- inside window 2 [1344, 1568)
global BODY_LEN: u32 = 1520; // past the end of the name string

// `"limit": 2500` snippet (13 bytes): key(8) + space + "2500".
fn limit_snippet() -> [u8; 13] {
    "\"limit\": 2500".as_bytes()
}

// `"names": [\n      "John Smith"\n` snippet: key(8) + space + '[' + newline + 6 spaces + '"name"'...
fn name_snippet() -> [u8; 30] {
    "\"names\": [\n      \"John Smith\"\n".as_bytes()
}

// Build the realistic plaintext buffer: benign filler everywhere, with the two field snippets spliced
// in at their real byte offsets. Returns (buf, body_len).
fn load() -> ([u8; MAX_PT_BYTES], u32) {
    let mut buf: [u8; MAX_PT_BYTES] = [0; MAX_PT_BYTES];
    // Benign filler over the body region: a comma byte (',', 0x2c) -- never a digit, quote, or '[', so
    // it can't be mistaken for a value/name/bracket and won't collide with the field keys.
    for i in 0..BODY_LEN {
        buf[i] = 0x2c;
    }
    let lim = limit_snippet();
    for i in 0..13 {
        buf[LIMIT_OFFSET + i] = lim[i];
    }
    let nm = name_snippet();
    for i in 0..30 {
        buf[NAME_OFFSET + i] = nm[i];
    }
    (buf, BODY_LEN)
}

// The decrypt windows MUST actually cover these real offsets (this is the soundness contract lib.nr
// enforces at runtime; here we check it at the fixture level so the tests stay honest).
#[test]
fn test_real_offsets_fall_inside_decrypt_windows() {
    assert(LIMIT_OFFSET < W1_BYTES, "limit must be inside window 1");
    assert(NAME_OFFSET >= W2_START_BYTES, "name must start in window 2");
    // worst-case forward read from the name key (matches lib.nr's name_read_span = 106).
    let name_read_span: u32 = 8 + MAX_WS + 1 + MAX_WS + 1 + MAX_NAME;
    assert(NAME_OFFSET + name_read_span <= W2_END_BYTES, "name read span must fit window 2");
}

#[test]
fn test_parses_credit_limit() {
    let (buf, _) = load();
    assert(find_credit_limit(buf, 0, LIMIT_OFFSET) == 2500);
}

#[test]
fn test_check_accepts_sufficient_limit() {
    let (buf, len) = load();
    let commitment = check::<100>(buf, 0, len, 7, LIMIT_OFFSET, NAME_OFFSET);
    assert(commitment != 0); // a name commitment was produced
}

#[test(should_fail_with = "credit limit below threshold")]
fn test_check_rejects_low_limit() {
    let (buf, len) = load();
    // require >= 10000 but the response says 2500
    let _ = check::<10000>(buf, 0, len, 7, LIMIT_OFFSET, NAME_OFFSET);
}

#[test(should_fail_with = "json hint pattern mismatch")]
fn test_limit_hint_must_point_at_pattern() {
    let (buf, _) = load();
    let _ = find_credit_limit(buf, 0, LIMIT_OFFSET - 3); // wrong offset -> pattern check fails
}

#[test]
fn test_name_commitment_is_deterministic() {
    let (buf, _) = load();
    assert(commit_name(buf, 0, NAME_OFFSET) == commit_name(buf, 0, NAME_OFFSET));
}

#[test(should_fail_with = "json hint pattern mismatch")]
fn test_name_hint_must_point_at_pattern() {
    let (buf, _) = load();
    // a hint that doesn't point at `"names":["` must be rejected
    let _ = commit_name(buf, 0, NAME_OFFSET - 5);
}
