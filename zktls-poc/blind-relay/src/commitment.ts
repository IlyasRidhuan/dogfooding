// The relay's signed commitment (relay-attested SNI).
//
// The relay is KEY-BLIND: every byte it sees is ChaCha20-Poly1305 ciphertext /
// TLS records. It never sees keys or plaintext. For each server->client (s2c)
// TLS record it forwards, it computes a per-record commitment with the SAME
// formula the circuit uses for the record it decrypts:
//
//   rec_commit = SHA256( header[5] || tag[16] || SHA256(ciphertext) )
//
// where the TLS record = header[5] (opaque_type ‖ legacy_version ‖ 2-byte
// length) followed by `fragment[length]`; ciphertext = fragment minus its
// trailing 16-byte Poly1305 tag. The relay can't tell handshake records from
// app-data (no keys) — that's fine, it commits to ALL s2c records.
//
// It signs SHA256( host[MAX_HOST_LEN] ‖ record_commitments[MAX_RECORDS*32] ‖
// le64(time) ) — a FIXED-LAYOUT preimage (host zero-padded, unused record slots
// zero) so the in-circuit SHA-256 has constant length — with the secp256k1 relay
// key. The circuit verifies that signature, asserts `host` is the pinned Plaid
// host (relay-attested SNI), and asserts the record it decrypted is a member of
// `record_commitments[0..n_records]`.

import { createHash } from "node:crypto";

import { signPrehash, publicKeyHex, KEY_ALGORITHM } from "./relay-key.ts";

// MUST match the circuit globals in ../../aes_gcm/zktls_credit_attestation/lib/src/lib.nr.
export const MAX_HOST_LEN = 64;
export const MAX_RECORDS = 8;
const TAG_LEN = 16;

export interface Commitment {
  /** Server host the relay dialed (relay-attested SNI / connect target). */
  host: string;
  /** The host:port the relay actually dialed (its TCP connect target). */
  target: string;
  /** Per-s2c-record commitments (hex), in stream order, length = n_records. */
  record_commitments: string[];
  /** Number of s2c records committed (== record_commitments.length). */
  n_records: number;
  /** Unix seconds at connection close. */
  time: number;
}

export interface SignedCommitment {
  type: "commitment";
  commitment: Commitment;
  /** Algorithm of `signature` / `relay_pubkey` (always "secp256k1"). */
  alg: string;
  /** Relay (notary) public key, raw X‖Y hex — the value the circuit pins. */
  relay_pubkey: string;
  /** secp256k1 signature (raw r‖s, 64 bytes, low-s) over `binding_hash` (hex). */
  signature: string;
}

/**
 * Streaming TLS-record splitter for one direction (s2c). Feed it raw bytes as
 * they arrive; it emits complete TLS records. A record is header[5] (the last 2
 * bytes are the big-endian fragment length) followed by `length` fragment bytes.
 */
export class RecordSplitter {
  private buf: Buffer = Buffer.alloc(0);
  private records: Buffer[] = [];

  push(chunk: Buffer): void {
    this.buf = this.buf.length === 0 ? chunk : Buffer.concat([this.buf, chunk]);
    // Extract as many complete records as are buffered.
    for (;;) {
      if (this.buf.length < 5) break;
      const fragLen = (this.buf[3] << 8) | this.buf[4];
      const total = 5 + fragLen;
      if (this.buf.length < total) break;
      this.records.push(this.buf.subarray(0, total));
      this.buf = this.buf.subarray(total);
    }
  }

  /** Complete records seen so far (in order). Any trailing partial bytes are dropped. */
  done(): Buffer[] {
    return this.records;
  }
}

/** Per-record commitment SHA256( header[5] ‖ tag[16] ‖ SHA256(ciphertext) ).
 *  This is the TLS 1.3 / ChaCha20-Poly1305 shape (the `ciphertext_attestation` ChaCha circuit). */
export function recordCommitment(record: Buffer): string {
  const header = record.subarray(0, 5);
  const fragment = record.subarray(5);
  // ciphertext = fragment minus the trailing 16-byte Poly1305 tag.
  const ct = fragment.subarray(0, Math.max(0, fragment.length - TAG_LEN));
  const tag = fragment.subarray(Math.max(0, fragment.length - TAG_LEN));
  const ctDigest = createHash("sha256").update(ct).digest();
  return createHash("sha256")
    .update(header)
    .update(tag)
    .update(ctDigest)
    .digest("hex");
}

const EXPLICIT_NONCE_LEN = 8;

/**
 * TLS 1.2 / AES-128-GCM per-record commitment (the `zktls_credit_attestation` circuit's
 * `record_layer_tls12::commitment`):
 *   SHA256( aad(13) ‖ explicit_nonce(8) ‖ tag(16) ‖ SHA256(ciphertext) )
 * where, on the wire, an application-data fragment is `explicit_nonce(8) ‖ ciphertext ‖ tag(16)` and
 *   aad = seq(8, big-endian) ‖ type(1) ‖ version(2) ‖ ciphertext_len(2, big-endian)   (RFC 5288).
 * The relay is still KEY-BLIND: every field here is read straight off the cleartext record framing
 * (the seq is the index of this app-data record in the s2c direction). `seq` is the per-direction
 * AEAD sequence number the capturer assigns to this record.
 */
export function recordCommitmentTls12Gcm(record: Buffer, seq: number): string {
  const type = record[0];
  const version = record.subarray(1, 3);
  const fragment = record.subarray(5);
  const explicitNonce = fragment.subarray(0, EXPLICIT_NONCE_LEN);
  const ct = fragment.subarray(EXPLICIT_NONCE_LEN, Math.max(EXPLICIT_NONCE_LEN, fragment.length - TAG_LEN));
  const tag = fragment.subarray(Math.max(EXPLICIT_NONCE_LEN, fragment.length - TAG_LEN));

  const aad = Buffer.alloc(13);
  aad.writeBigUInt64BE(BigInt(seq), 0);
  aad[8] = type;
  version.copy(aad, 9, 0, 2);
  aad.writeUInt16BE(ct.length, 11);

  const ctDigest = createHash("sha256").update(ct).digest();
  return createHash("sha256")
    .update(aad)
    .update(explicitNonce)
    .update(tag)
    .update(ctDigest)
    .digest("hex");
}

/**
 * Build the FIXED-LAYOUT signing preimage the circuit reconstructs:
 *   host[MAX_HOST_LEN] ‖ record_commitments[MAX_RECORDS*32] ‖ le64(time)
 * host is UTF-8, zero-padded; unused record slots are zero.
 */
export function serializeForSigning(c: Commitment): Buffer {
  const hostBuf = Buffer.alloc(MAX_HOST_LEN);
  Buffer.from(c.host, "utf8").copy(hostBuf, 0, 0, MAX_HOST_LEN);

  const recBuf = Buffer.alloc(MAX_RECORDS * 32);
  for (let i = 0; i < c.record_commitments.length && i < MAX_RECORDS; i++) {
    Buffer.from(c.record_commitments[i], "hex").copy(recBuf, i * 32, 0, 32);
  }

  const timeBuf = Buffer.alloc(8);
  timeBuf.writeBigUInt64LE(BigInt(c.time));

  return Buffer.concat([hostBuf, recBuf, timeBuf]);
}

export function bindingHash(c: Commitment): Buffer {
  return createHash("sha256").update(serializeForSigning(c)).digest();
}

export function signCommitment(c: Commitment): SignedCommitment {
  const hash = bindingHash(c);
  return {
    type: "commitment",
    commitment: c,
    alg: KEY_ALGORITHM,
    relay_pubkey: publicKeyHex(),
    signature: signPrehash(hash).toString("hex"),
  };
}
