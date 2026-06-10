//! Module 6 -- HTTP framing + mandatory identity-encoding check.
//!
//! Locates the JSON body (after the `\r\n\r\n` header/body separator), asserts an HTTP/1.1 200
//! status, and ENFORCES an uncompressed body. Plaid honors `Accept-Encoding: identity` by OMITTING
//! the `Content-Encoding` header entirely (confirmed), and a compressed body has no in-circuit
//! decompression, so we assert NO `Content-Encoding` header is present -- absence => identity.
//!
//! Header scanning is bounded to the first MAX_HEADER bytes (Plaid response headers are well under
//! this); the body/boundary must appear within that window.

use crate::MAX_PT_BYTES;

global MAX_HEADER: u32 = 512;

/// Returns (body_start, body_len). Asserts: header boundary found, status 200, no Content-Encoding.
pub fn body(pt: [u8; MAX_PT_BYTES], pt_len: u32) -> (u32, u32) {
    // 1) find the "\r\n\r\n" header/body boundary
    let mut bstart: u32 = 0;
    let mut found: bool = false;
    for i in 0..MAX_HEADER {
        if !found {
            if (pt[i] == 13) & (pt[i + 1] == 10) & (pt[i + 2] == 13) & (pt[i + 3] == 10) {
                bstart = i + 4;
                found = true;
            }
        }
    }
    assert(found, "header/body boundary not found in first 512 bytes");

    // 2) status line must begin "HTTP/1.1 200"
    let ok = "HTTP/1.1 200".as_bytes();
    for i in 0..12 {
        assert(pt[i] == ok[i], "not an HTTP/1.1 200 response");
    }

    // 3) no Content-Encoding header (=> identity / uncompressed). Check both canonical and
    //    lowercased (HTTP/2) header names within the header region.
    let ce1 = "Content-Encoding".as_bytes(); // 16 bytes
    let ce2 = "content-encoding".as_bytes();
    let mut has_ce: bool = false;
    for i in 0..MAX_HEADER {
        let in_header = i < bstart;
        let mut m1: bool = true;
        let mut m2: bool = true;
        for j in 0..16 {
            if pt[i + j] != ce1[j] {
                m1 = false;
            }
            if pt[i + j] != ce2[j] {
                m2 = false;
            }
        }
        if (m1 | m2) & in_header {
            has_ce = true;
        }
    }
    assert(!has_ce, "response carries a Content-Encoding (must be identity/uncompressed)");

    (bstart, pt_len - bstart)
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

#[test]
fn test_locates_json_body() {
    let resp = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\r\n{\"limit\":2500}"
        .as_bytes();
    let n = resp.len();
    let mut buf: [u8; MAX_PT_BYTES] = [0; MAX_PT_BYTES];
    for i in 0..n {
        buf[i] = resp[i];
    }
    let (start, len) = body(buf, n as u32);
    assert(buf[start] == 0x7b, "body must start at '{'");
    assert(len == (n as u32) - start, "body length");
}

#[test(should_fail_with = "Content-Encoding")]
fn test_rejects_compressed() {
    let resp = "HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\n\r\n{}".as_bytes();
    let n = resp.len();
    let mut buf: [u8; MAX_PT_BYTES] = [0; MAX_PT_BYTES];
    for i in 0..n {
        buf[i] = resp[i];
    }
    let _ = body(buf, n as u32);
}

#[test(should_fail_with = "200")]
fn test_rejects_non_200() {
    let resp = "HTTP/1.1 403 Forbidden\r\n\r\n{}".as_bytes();
    let n = resp.len();
    let mut buf: [u8; MAX_PT_BYTES] = [0; MAX_PT_BYTES];
    for i in 0..n {
        buf[i] = resp[i];
    }
    let _ = body(buf, n as u32);
}
