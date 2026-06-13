// The relay's signed commitment (relay-attested SNI) — Schnorr-Grumpkin-Poseidon2.
//
// The relay is KEY-BLIND: every byte it sees is AES-128-GCM / TLS ciphertext. It never sees keys or
// plaintext. For each server->client (s2c) TLS record it forwards, it computes a per-record commitment
// FIELD with the SAME formula the circuit uses (msg_spec.ts == msg_spec.nr):
//
//   rec_commit = Poseidon2([pack_be(aad13), pack_be(nonce8), pack_be(tag16), poseidon2_bytes(ct)])
//
// where, on the wire, a TLS 1.2 app-data fragment is `explicit_nonce(8) ‖ ciphertext ‖ tag(16)` and
//   aad = seq(8, big-endian) ‖ type(1) ‖ version(2) ‖ ciphertext_len(2, big-endian)   (RFC 5288).
//
// It signs the message FIELD msg_spec.bindingMessage(host, record_commitments, time) with the
// Schnorr-Grumpkin-Poseidon2 relay key. The circuit verifies that signature, asserts `host` is the
// pinned Plaid host (relay-attested SNI), and asserts the record it decrypted is a member of
// `record_commitments[0..n_records]`.

import { signMessage, publicKeyHex, KEY_ALGORITHM } from "./relay-key.ts";
import {
  recordCommitment as recordCommitmentField,
  bindingMessage,
  EMPTY_RECORD_COMMITMENT,
  MAX_HOST_LEN,
  MAX_RECORDS,
} from "./msg_spec.ts";

const TAG_LEN = 16;
const EXPLICIT_NONCE_LEN = 8;
export { MAX_HOST_LEN, MAX_RECORDS };

export interface Commitment {
  /** Server host the relay dialed (relay-attested SNI / connect target). */
  host: string;
  /** The host:port the relay actually dialed (its TCP connect target). */
  target: string;
  /** Per-s2c-record commitment FIELDS (0x-hex), in stream order, length = n_records. */
  record_commitments: string[];
  /** Number of s2c records committed (== record_commitments.length). */
  n_records: number;
  /** Unix seconds at connection close. */
  time: number;
}

export interface SignedCommitment {
  type: "commitment";
  commitment: Commitment;
  /** Algorithm (always "schnorr-grumpkin-poseidon2"). */
  alg: string;
  /** Relay (notary) Grumpkin public key, "0x<x>:0x<y>" — the value the circuit pins. */
  relay_pubkey: string;
  /** Schnorr signature (s, e) over `bindingMessage`, as the circuit's 128-bit limbs (0x-hex). */
  signature: { s_lo: string; s_hi: string; e_lo: string; e_hi: string };
  /** The signed message Field (0x-hex), for debugging / the merge cross-check. */
  message: string;
}

/**
 * Streaming TLS-record splitter for one direction (s2c). Feed it raw bytes as they arrive; it emits
 * complete TLS records. A record is header[5] (the last 2 bytes are the big-endian fragment length)
 * followed by `length` fragment bytes.
 */
export class RecordSplitter {
  private buf: Buffer = Buffer.alloc(0);
  private records: Buffer[] = [];

  push(chunk: Buffer): void {
    this.buf = this.buf.length === 0 ? chunk : Buffer.concat([this.buf, chunk]);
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

const hexF = (v: bigint): string => "0x" + v.toString(16).padStart(64, "0");

/**
 * TLS 1.2 / AES-128-GCM per-record commitment FIELD (the circuit's `record_layer_tls12::commitment`).
 * The relay is KEY-BLIND: every field is read straight off the cleartext record framing (the seq is
 * the AEAD sequence number the capturer assigns to this record).
 */
export async function recordCommitmentTls12Gcm(record: Buffer, seq: number): Promise<string> {
  const type = record[0];
  const version = record.subarray(1, 3);
  const fragment = record.subarray(5);
  const explicitNonce = fragment.subarray(0, EXPLICIT_NONCE_LEN);
  const ct = fragment.subarray(
    EXPLICIT_NONCE_LEN,
    Math.max(EXPLICIT_NONCE_LEN, fragment.length - TAG_LEN),
  );
  const tag = fragment.subarray(Math.max(EXPLICIT_NONCE_LEN, fragment.length - TAG_LEN));

  const aad = Buffer.alloc(13);
  aad.writeBigUInt64BE(BigInt(seq), 0);
  aad[8] = type;
  version.copy(aad, 9, 0, 2);
  aad.writeUInt16BE(ct.length, 11);

  const f = await recordCommitmentField(aad, Buffer.from(explicitNonce), Buffer.from(tag), Buffer.from(ct));
  return hexF(f);
}

/** The per-record commitment FIELDS, zero-padded to MAX_RECORDS with the empty-slot field, in order. */
function paddedCommitmentFields(c: Commitment): bigint[] {
  const recs: bigint[] = c.record_commitments.slice(0, MAX_RECORDS).map((h) => BigInt(h));
  while (recs.length < MAX_RECORDS) recs.push(EMPTY_RECORD_COMMITMENT);
  return recs;
}

/** Host as the fixed MAX_HOST_LEN-byte zero-padded buffer the circuit reconstructs. */
function hostBuffer(host: string): Buffer {
  const b = Buffer.alloc(MAX_HOST_LEN);
  Buffer.from(host, "utf8").copy(b, 0, 0, MAX_HOST_LEN);
  return b;
}

/** The signed message Field for a commitment (msg_spec.bindingMessage). */
export async function bindingMessageFor(c: Commitment): Promise<bigint> {
  return bindingMessage(hostBuffer(c.host), paddedCommitmentFields(c), c.time);
}

export async function signCommitment(c: Commitment): Promise<SignedCommitment> {
  const message = await bindingMessageFor(c);
  const { sLo, sHi, eLo, eHi } = await signMessage(message);
  return {
    type: "commitment",
    commitment: c,
    alg: KEY_ALGORITHM,
    relay_pubkey: await publicKeyHex(),
    signature: { s_lo: hexF(sLo), s_hi: hexF(sHi), e_lo: hexF(eLo), e_hi: hexF(eHi) },
    message: hexF(message),
  };
}
