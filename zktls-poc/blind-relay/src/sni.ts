// Parse the SNI (server_name extension) out of a cleartext TLS ClientHello.
//
// In TLS 1.3 the ClientHello is sent in the clear (it carries the key_share the
// rest of the handshake is encrypted under), so a key-blind relay CAN read the
// SNI without ever holding a key. We parse only enough structure to reach the
// server_name extension; everything else is skipped by length.
//
// Wire layout we walk (RFC 8446 / RFC 6066):
//   TLS record:    type(1)=0x16 | legacy_version(2) | length(2) | fragment...
//   Handshake:     msg_type(1)=0x01 (ClientHello) | length(3) | body...
//   ClientHello:   client_version(2) | random(32)
//                  | session_id:        len(1)  + bytes
//                  | cipher_suites:      len(2)  + bytes
//                  | compression_methods len(1)  + bytes
//                  | extensions:         len(2)  + bytes
//   Extension:     ext_type(2) | ext_len(2) | ext_data...
//   server_name (type 0x0000):
//                  server_name_list: len(2)
//                  entry: name_type(1)=0x00 (host_name) | name_len(2) | host bytes (ASCII)

/**
 * Extract the SNI host_name from a buffer that begins with a TLS handshake
 * record containing a ClientHello. Returns null if the buffer does not start
 * with a ClientHello or has no server_name extension.
 *
 * `buf` may be a partial stream prefix; we only require enough bytes to cover
 * the ClientHello and its server_name extension.
 */
export function parseSniFromClientHello(buf: Buffer): string | null {
  let p = 0;
  // TLS record header
  if (buf.length < 5) return null;
  if (buf[p] !== 0x16) return null; // not a handshake record
  // buf[1..3] = legacy record version, buf[3..5] = record length (ignored: a
  // ClientHello can in principle span records, but in practice it is one).
  p = 5;

  // Handshake header
  if (buf.length < p + 4) return null;
  if (buf[p] !== 0x01) return null; // not a ClientHello
  // 3-byte handshake length at buf[p+1..p+4] (ignored; we bound by buf.length).
  p += 4;

  // ClientHello: client_version(2) + random(32)
  p += 2 + 32;
  if (p > buf.length) return null;

  // session_id
  p = skipVec8(buf, p);
  if (p < 0) return null;

  // cipher_suites
  p = skipVec16(buf, p);
  if (p < 0) return null;

  // compression_methods
  p = skipVec8(buf, p);
  if (p < 0) return null;

  // extensions
  if (p + 2 > buf.length) return null;
  const extTotal = buf.readUInt16BE(p);
  p += 2;
  const extEnd = p + extTotal;
  if (extEnd > buf.length) return null;

  while (p + 4 <= extEnd) {
    const extType = buf.readUInt16BE(p);
    const extLen = buf.readUInt16BE(p + 2);
    const extData = p + 4;
    if (extData + extLen > extEnd) return null;
    if (extType === 0x0000) {
      return parseServerNameExtension(buf.subarray(extData, extData + extLen));
    }
    p = extData + extLen;
  }
  return null;
}

function parseServerNameExtension(ext: Buffer): string | null {
  // server_name_list: len(2)
  if (ext.length < 2) return null;
  const listLen = ext.readUInt16BE(0);
  let p = 2;
  const end = Math.min(2 + listLen, ext.length);
  while (p + 3 <= end) {
    const nameType = ext[p];
    const nameLen = ext.readUInt16BE(p + 1);
    const nameStart = p + 3;
    if (nameStart + nameLen > end) return null;
    if (nameType === 0x00) {
      // host_name — ASCII per RFC 6066
      return ext.subarray(nameStart, nameStart + nameLen).toString("ascii");
    }
    p = nameStart + nameLen;
  }
  return null;
}

/** Skip a vector prefixed by a 1-byte length. Returns new offset or -1 on overrun. */
function skipVec8(buf: Buffer, p: number): number {
  if (p + 1 > buf.length) return -1;
  const len = buf[p];
  const next = p + 1 + len;
  return next <= buf.length ? next : -1;
}

/** Skip a vector prefixed by a 2-byte length. Returns new offset or -1 on overrun. */
function skipVec16(buf: Buffer, p: number): number {
  if (p + 2 > buf.length) return -1;
  const len = buf.readUInt16BE(p);
  const next = p + 2 + len;
  return next <= buf.length ? next : -1;
}
