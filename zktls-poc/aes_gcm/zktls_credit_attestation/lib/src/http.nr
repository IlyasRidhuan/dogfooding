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

    // 4) detect Transfer-Encoding: chunked. Plaid's /identity/get uses chunked framing (no
    //    Content-Length), so the bytes right after the header boundary are a chunk-size line
    //    `<hex>\r\n` rather than the JSON `{`. Check both canonical and lowercased (HTTP/2)
    //    header names within the header region.
    let te1 = "Transfer-Encoding".as_bytes(); // 17 bytes
    let te2 = "transfer-encoding".as_bytes();
    let mut is_chunked: bool = false;
    for i in 0..MAX_HEADER {
        let in_header = i < bstart;
        let mut m1: bool = true;
        let mut m2: bool = true;
        for j in 0..17 {
            if pt[i + j] != te1[j] {
                m1 = false;
            }
            if pt[i + j] != te2[j] {
                m2 = false;
            }
        }
        if (m1 | m2) & in_header {
            is_chunked = true;
        }
    }

    // 5) if chunked, skip the FIRST chunk-size line `<hex-digits>\r\n` so body_start lands on the
    //    first JSON byte. For a ~2KB response this is a SINGLE chunk: `<hexsize>\r\n{...}\r\n0\r\n\r\n`.
    //    We scan from bstart for the chunk-size line's terminating `\r\n` and advance past it.
    //    LIMITATION: only the first chunk is unwrapped. A multi-chunk body would carry interleaved
    //    `\r\n<hex>\r\n` framing inside the returned region; that is not handled here (single-chunk
    //    only). body_len stays conservative (to end of plaintext); the downstream json scan operates
    //    on offsets within this region and stops at the JSON structure, so trailing `\r\n0\r\n\r\n`
    //    framing past the closing `}` is harmless.
    let mut start = bstart;
    if is_chunked {
        let mut skip_to: u32 = bstart;
        let mut found_sz: bool = false;
        // chunk-size line is short; bound the scan generously past the boundary.
        for i in 0..MAX_HEADER {
            let idx = bstart + i;
            if !found_sz {
                if (pt[idx] == 13) & (pt[idx + 1] == 10) {
                    skip_to = idx + 2;
                    found_sz = true;
                }
            }
        }
        assert(found_sz, "chunked body: chunk-size line terminator not found");
        start = skip_to;
    }

    (start, pt_len - start)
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

#[test]
fn test_locates_json_body_chunked() {
    // Single-chunk response: headers + `\r\n\r\n` + `<hexsize>\r\n{...}\r\n0\r\n\r\n`.
    let resp = "HTTP/1.1 200 OK\r\nContent-Type: application/json; charset=utf-8\r\nTransfer-Encoding: chunked\r\n\r\nd\r\n{\"limit\":2500}\r\n0\r\n\r\n"
        .as_bytes();
    let n = resp.len();
    let mut buf: [u8; MAX_PT_BYTES] = [0; MAX_PT_BYTES];
    for i in 0..n {
        buf[i] = resp[i];
    }
    let (start, _len) = body(buf, n as u32);
    assert(buf[start] == 0x7b, "chunked body must start at '{'");
}

// REAL-LAYOUT chunked response: realistic header block, then a chunk-size line, then a body that
// EXTENDS deep into the record (the `"names"` field is at ~block 87 in the genuine /identity/get
// response). We assert body_start lands inside decrypt WINDOW 1 (< W1*16) -- the same soundness
// boundary lib.nr enforces for body_start -- so http framing + the two-window decode line up.
#[test]
fn test_chunked_body_start_inside_window1() {
    // ~190-byte header block (status line + several realistic headers) + boundary, then `<hex>\r\n` +
    // JSON `{`. body_start lands ~byte 197, well inside window 1 (768 bytes / 48 blocks).
    let resp = "HTTP/1.1 200 OK\r\nServer: nginx\r\nDate: Mon, 09 Jun 2026 00:00:00 GMT\r\nContent-Type: application/json; charset=utf-8\r\nX-Request-Id: abc123def456\r\nTransfer-Encoding: chunked\r\n\r\n5d2\r\n{\"accounts\":["
        .as_bytes();
    let n = resp.len();
    let mut buf: [u8; MAX_PT_BYTES] = [0; MAX_PT_BYTES];
    for i in 0..n {
        buf[i] = resp[i];
    }
    // a long body so the (conservative) body_len is non-trivial, mimicking a ~1.5KB response.
    let (start, _len) = body(buf, 1520);
    assert(buf[start] == 0x7b, "chunked body must start at '{'");
    // body_start must be inside decrypt window 1 (matches lib.nr's `body_start < W1_BYTES` assertion).
    assert(start < crate::aead_gcm::W1_BYTES, "body_start must lie inside decrypt window 1");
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
