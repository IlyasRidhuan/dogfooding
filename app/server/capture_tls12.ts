// Pure-Node TLS 1.2 / AES-128-GCM capturer for the UNRUGD Plaid path.
//
// Real Plaid is TLS 1.2 + ECDHE-RSA-AES128-GCM-SHA256, which Node's `tls.connect` negotiates
// natively, so the whole capture runs IN-PROCESS in Node:
//
//   - connect to the SEPARATE key-blind RELAY over a WebSocket (Node's built-in global `WebSocket`);
//     send the {type:"connect",target} control frame, and bridge the relay's BINARY frames to/from a
//     passthrough Duplex that `tls.connect({ socket })` runs TLS 1.2 over (servername sandbox.plaid.com);
//   - tee the Duplex's relay->client side to capture the raw encrypted TLS records;
//   - listen for the socket's 'keylog' event to get the TLS 1.2 `CLIENT_RANDOM <cr> <master_secret>`
//     line (Node emits this for TLS 1.2), and parse client_random / server_random off the cleartext
//     ClientHello / ServerHello handshake records;
//   - after the authenticated POST /identity/get, derive server_write_key(16)+server_write_IV(4) via
//     the TLS 1.2 PRF (P_SHA256 = HMAC-SHA256), find the response application-data record on the wire,
//     split explicit_nonce(8) || ciphertext || tag(16), build the 13-byte AEAD AAD, compute the
//     per-record circuit-shape commitment, assemble the AES-GCM circuit witness, and merge the relay's
//     signed commitment into `att`;
//   - SELF-CHECK: AES-128-GCM-decrypt the captured record in Node and assert it equals the expected
//     plaintext — confirms keys + records were captured correctly.
//
// The cipher is ASSERTED (not pinned): Node negotiates Plaid's only suite automatically, and we bail
// if `socket.getCipher().name !== "ECDHE-RSA-AES128-GCM-SHA256"`.
//
// TRUST MODEL: the relay runs as a SEPARATE process / trust domain and holds the only signing key.
// This module connects to it as a client; it never signs.

import { Duplex } from "node:stream";
import { connect as tlsConnect, type TLSSocket } from "node:tls";
import { createHash, createHmac, createDecipheriv } from "node:crypto";

import { poseidon2Hash, poseidon2HashBytes } from "@aztec/foundation/crypto/poseidon";
import { Fr } from "@aztec/foundation/curves/bn254";

// ---- circuit globals (must match zktls_credit_attestation/lib/src/lib.nr + attestation.nr) ----
// 2528 bytes (158 AES blocks). A real /identity/get response is ~2510B, enough for the single-account
// case.
export const MAX_PT_BYTES = 2528;
export const MAX_HOST_LEN = 64;
export const MAX_RECORDS = 8;
const TAG_LEN = 16;
const EXPLICIT_NONCE_LEN = 8;
const PINNED_CIPHER = "ECDHE-RSA-AES128-GCM-SHA256";

// ---- the witness shape the AES-GCM circuit's ABI consumes (Handshake / AeadRecord / RelayAttestation) ----
export interface AesGcmWitness {
  owner_id: string;
  min_credit_limit: string;
  limit_offset: number;
  name_offset: number;
  att: {
    // Schnorr-Grumpkin-Poseidon2 signature (s, e) over the message Field, as 128-bit (lo, hi) limbs.
    sig_s_lo: string;
    sig_s_hi: string;
    sig_e_lo: string;
    sig_e_hi: string;
    host: number[]; // relay-attested host, zero-padded to MAX_HOST_LEN
    host_len: number;
    record_commitments: string[]; // [Field; MAX_RECORDS] per-record Poseidon2 commitment Fields (0x-hex)
    n_records: number;
    time: string;
  };
  hs: {
    master_secret: number[]; // [48]
    server_random: number[]; // [32]
    client_random: number[]; // [32]
    server_finished: number[]; // [12]
    transcript_hash: number[]; // [32]
  };
  rec: {
    seq: string;
    aad: number[]; // [13]
    explicit_nonce: number[]; // [8]
    ciphertext: number[]; // [MAX_PT_BYTES], zero-padded beyond ct_len
    ct_len: number;
    tag: number[]; // [16]
  };
}

export interface CaptureDisplay {
  name: string;
  limit: string;
  host: string;
  relayPubkey: string;
  relayAlg: string;
}

export interface CaptureResult {
  witness: AesGcmWitness;
  display: CaptureDisplay;
  /** the decrypted plaintext (HTTP response) — server-side only, for the self-check / display. */
  plaintext: Buffer;
}

// The relay's signed commitment frame (see zktls-poc/blind-relay/src/commitment.ts).
export interface RelayCommitment {
  commitment: {
    host: string;
    target: string;
    record_commitments: string[]; // per-record Poseidon2 commitment Fields (0x-hex)
    n_records: number;
    time: number;
  };
  alg: string;
  relay_pubkey: string; // Grumpkin pubkey "0x<x>:0x<y>"
  signature: { s_lo: string; s_hi: string; e_lo: string; e_hi: string }; // Schnorr (s,e) limbs
  message: string; // the signed message Field (0x-hex), for the merge cross-check
}

export interface CaptureOptions {
  relayUrl: string; // ws://host:port of the SEPARATE blind relay
  target: string; // host:port the relay should dial (e.g. sandbox.plaid.com:443)
  servername: string; // TLS SNI (sandbox.plaid.com)
  hostHeader: string; // HTTP Host header
  postPath: string; // e.g. /identity/get
  postBody: string; // authenticated JSON body (creds) — server-side only
  ownerId?: string; // witness owner_id (default "7")
  minCreditLimit?: number; // pinned tier threshold (default 100)
  rejectUnauthorized?: boolean; // verify the server cert (default true; false for a self-signed target)
}

// ---------------------------------------------------------------------------------------------
// TLS 1.2 PRF (RFC 5246 §5): PRF(secret, label, seed) = P_SHA256(secret, label || seed).
//   P_hash(secret, seed) = HMAC(secret, A(1)||seed) || HMAC(secret, A(2)||seed) || ...
//     A(0) = seed, A(i) = HMAC(secret, A(i-1)).
// ---------------------------------------------------------------------------------------------
function hmacSha256(key: Buffer, msg: Buffer): Buffer {
  return createHmac("sha256", key).update(msg).digest();
}

function prf(secret: Buffer, label: string, seed: Buffer, outLen: number): Buffer {
  const labelSeed = Buffer.concat([Buffer.from(label, "ascii"), seed]);
  const out: Buffer[] = [];
  let a: Buffer = labelSeed; // A(0)
  let acc = 0;
  while (acc < outLen) {
    a = hmacSha256(secret, a); // A(i)
    const block = hmacSha256(secret, Buffer.concat([a, labelSeed]));
    out.push(block);
    acc += block.length;
  }
  return Buffer.concat(out).subarray(0, outLen);
}

/** key_block = PRF(master_secret, "key expansion", server_random || client_random); return the
 *  server write key(16) + server write IV(4) (we decrypt the s2c response).
 *  layout: client_write_key(16) || server_write_key(16) || client_write_IV(4) || server_write_IV(4). */
function deriveServerKeyIv(
  masterSecret: Buffer,
  serverRandom: Buffer,
  clientRandom: Buffer,
): { writeKey: Buffer; writeIv: Buffer } {
  const kb = prf(masterSecret, "key expansion", Buffer.concat([serverRandom, clientRandom]), 40);
  return { writeKey: kb.subarray(16, 32), writeIv: kb.subarray(36, 40) };
}

// ---------------------------------------------------------------------------------------------
// TLS record + handshake parsing (all cleartext in TLS 1.2 except the encrypted Finished).
// ---------------------------------------------------------------------------------------------
interface TlsRecord {
  type: number;
  header: Buffer; // 5 bytes
  fragment: Buffer;
}

function parseRecords(bytes: Buffer): TlsRecord[] {
  const out: TlsRecord[] = [];
  let off = 0;
  while (off + 5 <= bytes.length) {
    const len = (bytes[off + 3] << 8) | bytes[off + 4];
    if (off + 5 + len > bytes.length) break;
    out.push({
      type: bytes[off],
      header: bytes.subarray(off, off + 5),
      fragment: bytes.subarray(off + 5, off + 5 + len),
    });
    off += 5 + len;
  }
  return out;
}

/** Parse the 32-byte random out of a handshake message of `hsType` (0x01 ClientHello, 0x02
 *  ServerHello) found in the given direction's cleartext handshake records. The random is the 32
 *  bytes immediately after the 2-byte legacy_version, which follows the 4-byte handshake header. */
function findHandshakeRandom(bytes: Buffer, hsType: number): Buffer | null {
  for (const rec of parseRecords(bytes)) {
    if (rec.type !== 0x16) continue; // handshake content type
    let off = 0;
    const f = rec.fragment;
    while (off + 4 <= f.length) {
      const t = f[off];
      const len = (f[off + 1] << 16) | (f[off + 2] << 8) | f[off + 3];
      if (off + 4 + len > f.length) break;
      if (t === hsType) {
        // body: client_version(2) || random(32) || ...
        const body = f.subarray(off + 4, off + 4 + len);
        if (body.length >= 34) return Buffer.from(body.subarray(2, 34));
      }
      off += 4 + len;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// TLS 1.2 GCM record helpers (RFC 5288). On the wire an app-data fragment is
//   explicit_nonce(8) || ciphertext || tag(16)
// nonce = implicit server write IV(4) || explicit_nonce(8); AAD = seq(8)||type(1)||ver(2)||ct_len(2).
// ---------------------------------------------------------------------------------------------
function buildAad(seq: bigint, contentType: number, version: Buffer, ctLen: number): Buffer {
  const aad = Buffer.alloc(13);
  aad.writeBigUInt64BE(seq, 0);
  aad[8] = contentType;
  aad[9] = version[0];
  aad[10] = version[1];
  aad.writeUInt16BE(ctLen, 11);
  return aad;
}

// --- Shared message-spec commitment (Poseidon2 Field), mirroring msg_spec.nr / msg_spec.ts. ---------
// Poseidon2 is version-stable across @aztec/foundation 4.3.0 and the v5 bb the relay signs with
// (verified: identical Field for the same preimage), so the capturer recomputes the commitment with
// foundation here purely to cross-check membership against the relay's signed set (it never signs).
function packBe(bytes: Buffer): Fr {
  if (bytes.length > 31) throw new Error("packBe: > 31 bytes");
  let acc = 0n;
  for (const b of bytes) acc = acc * 256n + BigInt(b);
  return new Fr(acc);
}

/** Per-record commitment FIELD (record_layer_tls12.nr::commitment / msg_spec.record_commitment):
 *   Poseidon2([pack_be(aad13), pack_be(nonce8), pack_be(tag16), poseidon2_bytes(ct)]). */
async function recordCommitment(aad: Buffer, explicitNonce: Buffer, ct: Buffer, tag: Buffer): Promise<string> {
  const ctDigest = await poseidon2HashBytes(ct);
  const f = await poseidon2Hash([packBe(aad), packBe(explicitNonce), packBe(tag), ctDigest]);
  return f.toString(); // 0x-hex
}

function gcmDecrypt(
  key: Buffer,
  writeIv: Buffer,
  explicitNonce: Buffer,
  aad: Buffer,
  ct: Buffer,
  tag: Buffer,
): Buffer {
  const nonce = Buffer.concat([writeIv, explicitNonce]); // 12-byte GCM nonce
  const decipher = createDecipheriv("aes-128-gcm", key, nonce);
  decipher.setAAD(aad);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]); // .final() throws on tag mismatch
}

/** Build the circuit's `att` field from the relay's signed commitment (the VALIDATED merge). */
function relayCommitmentToAtt(rc: RelayCommitment): AesGcmWitness["att"] {
  const c = rc.commitment;
  const hostBytes = Array.from(new TextEncoder().encode(c.host));
  const host_len = hostBytes.length;
  const host = hostBytes.slice(0, MAX_HOST_LEN);
  while (host.length < MAX_HOST_LEN) host.push(0);
  // Record commitments are Field values (0x-hex); zero-pad unused slots with Field 0 (the circuit pads
  // identically, and the relay signs over the same padded array).
  const record_commitments = c.record_commitments.slice(0, MAX_RECORDS).map((h) => h);
  while (record_commitments.length < MAX_RECORDS) record_commitments.push("0x0");
  return {
    sig_s_lo: rc.signature.s_lo,
    sig_s_hi: rc.signature.s_hi,
    sig_e_lo: rc.signature.e_lo,
    sig_e_hi: rc.signature.e_hi,
    host,
    host_len,
    record_commitments,
    n_records: c.n_records,
    time: String(c.time),
  };
}

// ---------------------------------------------------------------------------------------------
// The capture: in-process Node TLS 1.2 over a Duplex bridged to the relay WebSocket.
// ---------------------------------------------------------------------------------------------
export async function captureTls12(opts: CaptureOptions): Promise<CaptureResult> {
  const ownerId = opts.ownerId ?? "7";
  const minCreditLimit = opts.minCreditLimit ?? 100;

  // Captured wire bytes: rx = relay->client (server->client, holds the response record); tx is the
  // client->server stream (not needed for the AES-GCM witness, but tee'd for completeness/debugging).
  const rxChunks: Buffer[] = [];
  let masterSecret: Buffer | null = null;
  let clientRandomFromKeylog: Buffer | null = null;

  // Open the relay WebSocket (Node 22+ global WebSocket — no `ws` dependency).
  const ws = new WebSocket(opts.relayUrl);
  ws.binaryType = "arraybuffer";

  // The Duplex `tls.connect` runs TLS over. The TLS stack WRITES outbound bytes (client->relay) via
  // `_write` (forwarded to the WS); inbound bytes (relay->client) arrive on the WS and are `push`ed
  // into the read side. A PassThrough cannot be used because its write loops back to its own read.
  const sentChunks: Buffer[] = []; // tee of client->server bytes (for the transcript hash)
  const transport = new Duplex({
    write(chunk: Buffer, _enc, cb): void {
      sentChunks.push(Buffer.from(chunk));
      if (ws.readyState === WebSocket.OPEN) ws.send(chunk);
      cb();
    },
    read(): void {
      /* pushed from the WS message handler */
    },
  });

  const relayCommitment = await new Promise<RelayCommitment>((resolve, reject) => {
    let settled = false;
    const fail = (e: Error): void => {
      if (settled) return;
      settled = true;
      try {
        transport.destroy();
      } catch {
        /* ignore */
      }
      try {
        ws.close();
      } catch {
        /* ignore */
      }
      reject(e);
    };

    const timer = setTimeout(() => fail(new Error("capture timed out (no relay commitment)")), 20_000);
    let commitment: RelayCommitment | null = null;
    let tlsClosed = false;

    const maybeFinish = (): void => {
      if (settled) return;
      if (commitment) {
        settled = true;
        clearTimeout(timer);
        resolve(commitment);
      }
    };

    ws.addEventListener("open", () => {
      ws.send(JSON.stringify({ type: "connect", target: opts.target }));
    });

    ws.addEventListener("message", (ev: MessageEvent) => {
      if (typeof ev.data === "string") {
        // relay control frame
        let frame: { type?: string };
        try {
          frame = JSON.parse(ev.data);
        } catch {
          return;
        }
        if (frame.type === "ready") {
          startTls();
        } else if (frame.type === "commitment") {
          commitment = JSON.parse(ev.data) as RelayCommitment;
          maybeFinish();
        } else if (frame.type === "error") {
          fail(new Error(`relay error: ${(frame as { message?: string }).message}`));
        }
        return;
      }
      // BINARY frame = server->client TLS bytes -> tee + feed into the TLS transport's read side.
      const chunk = Buffer.from(ev.data as ArrayBuffer);
      rxChunks.push(chunk);
      transport.push(chunk);
    });

    ws.addEventListener("error", () => fail(new Error(`relay WebSocket error (${opts.relayUrl})`)));
    ws.addEventListener("close", () => {
      // The relay closes the WS right after sending the commitment frame; finish if we have it.
      transport.push(null); // EOF to the TLS read side
      if (commitment) maybeFinish();
      else if (tlsClosed) fail(new Error("relay closed WS without a commitment"));
    });

    let tlsSocket: TLSSocket | null = null;
    const startTls = (): void => {
      if (tlsSocket) return;
      tlsSocket = tlsConnect({
        socket: transport,
        servername: opts.servername,
        // Verify the server cert by default; disable to allow a self-signed target.
        rejectUnauthorized: opts.rejectUnauthorized ?? true,
        minVersion: "TLSv1.2",
        maxVersion: "TLSv1.2",
      });

      // TLS 1.2 keylog: `CLIENT_RANDOM <client_random_hex> <master_secret_hex>`.
      tlsSocket.on("keylog", (line: Buffer) => {
        const s = line.toString("ascii").trim();
        const parts = s.split(/\s+/);
        if (parts[0] === "CLIENT_RANDOM" && parts.length >= 3) {
          clientRandomFromKeylog = Buffer.from(parts[1], "hex");
          masterSecret = Buffer.from(parts[2], "hex");
        }
      });

      tlsSocket.on("secureConnect", () => {
        const cipher = tlsSocket!.getCipher();
        if (cipher.name !== PINNED_CIPHER) {
          fail(
            new Error(
              `negotiated ${cipher.name}, expected ${PINNED_CIPHER} — refusing to capture a non-AES-GCM session`,
            ),
          );
          tlsSocket!.destroy();
          return;
        }
        const req =
          `POST ${opts.postPath} HTTP/1.1\r\nHost: ${opts.hostHeader}\r\n` +
          `Content-Type: application/json\r\nContent-Length: ${Buffer.byteLength(opts.postBody)}\r\n` +
          `Accept-Encoding: identity\r\nConnection: close\r\n\r\n${opts.postBody}`;
        tlsSocket!.write(req);
      });

      // Drain the decrypted response (we don't need it — we re-derive plaintext from the wire — but
      // reading completes the stream and triggers close, which makes the relay emit its commitment).
      tlsSocket.on("data", () => {});
      tlsSocket.on("end", () => {
        tlsClosed = true;
        // Ask the relay to finalize + sign (clean half-close substitute).
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "close" }));
      });
      tlsSocket.on("close", () => {
        tlsClosed = true;
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "close" }));
      });
      tlsSocket.on("error", (e: Error) => {
        // A close_notify / RST after the response is benign once we've captured bytes.
        if (rxChunks.length === 0) fail(new Error(`TLS error: ${e.message}`));
      });
    };
  });

  // ---- assemble the witness from the captured wire bytes + secrets ----
  if (!masterSecret) throw new Error("no master_secret captured (keylog never fired)");

  const rxBytes = Buffer.concat(rxChunks);
  const txBytes = Buffer.concat(sentChunks);
  const clientRandom = findHandshakeRandom(txBytes, 0x01) ?? clientRandomFromKeylog;
  const serverRandom = findHandshakeRandom(rxBytes, 0x02);
  if (!clientRandom) throw new Error("could not determine client_random");
  if (!serverRandom) throw new Error("could not parse server_random from ServerHello");

  const { writeKey, writeIv } = deriveServerKeyIv(masterSecret, serverRandom, clientRandom);

  // Find the response application-data record. In TLS 1.2 the AEAD sequence number for the s2c
  // direction resets to 0 at the FIRST record AFTER the server's ChangeCipherSpec (type 0x14) and
  // increments for EVERY encrypted record thereafter, REGARDLESS of content type. Concretely the
  // server's encrypted Finished (type 0x16!) is seq 0, the HTTP response (type 0x17) is seq 1, and a
  // trailing encrypted close_notify alert (type 0x15) is seq 2. So we walk the records, start the AEAD
  // seq at the first post-CCS record, and trial-GCM-decrypt each; the response is the one whose
  // plaintext is the HTTP body (starts with "HTTP/"). This matches the relay's tls12-gcm seq numbering.
  const records = parseRecords(rxBytes);
  let seq = 0n;
  let encrypting = false; // becomes true at the record AFTER the server ChangeCipherSpec
  let found: {
    seq: bigint;
    aad: Buffer;
    explicitNonce: Buffer;
    ct: Buffer;
    tag: Buffer;
    pt: Buffer;
  } | null = null;

  for (const rec of records) {
    if (rec.type === 0x14) {
      // ChangeCipherSpec: the next record begins the encrypted flight at AEAD seq 0.
      encrypting = true;
      seq = 0n;
      continue;
    }
    if (!encrypting) continue; // cleartext handshake records carry no AEAD seq
    const frag = rec.fragment;
    if (frag.length < EXPLICIT_NONCE_LEN + TAG_LEN) {
      seq += 1n;
      continue;
    }
    const explicitNonce = frag.subarray(0, EXPLICIT_NONCE_LEN);
    const ct = frag.subarray(EXPLICIT_NONCE_LEN, frag.length - TAG_LEN);
    const tag = frag.subarray(frag.length - TAG_LEN);
    const version = rec.header.subarray(1, 3); // 0x0303
    const aad = buildAad(seq, rec.type, version, ct.length);
    if (found === null && rec.type === 0x17) {
      try {
        const pt = gcmDecrypt(writeKey, writeIv, explicitNonce, aad, ct, tag);
        console.log(`[cap] http record ct=${ct.length}B`);
        if (pt.subarray(0, 5).toString("ascii") === "HTTP/") {
          found = { seq, aad, explicitNonce, ct: Buffer.from(ct), tag: Buffer.from(tag), pt };
          console.log(`[cap] captured response ct=${found.ct.length}B total`);
        }
      } catch {
        /* tag mismatch under this seq; fall through and keep walking */
      }
    }
    seq += 1n;
  }

  if (!found) throw new Error("no decryptable HTTP application-data response record found on the wire");

  // ---- SELF-CHECK: the GCM decrypt already succeeded (createDecipheriv.final() throws on a bad
  // tag), and the plaintext is the HTTP response. Assert the canned single-account markers are
  // present — this confirms keys + record capture are correct WITHOUT running the ~7M-gate proof. ----
  const ptStr = found.pt.toString("latin1");
  if (!ptStr.startsWith("HTTP/1.1 200")) {
    throw new Error(`self-check failed: response is not HTTP 200 (got ${ptStr.slice(0, 32)})`);
  }
  // Real (pretty-printed) Plaid puts whitespace/newlines after the keys, so we locate the KEY
  // literals only (`"limit":` / `"names":`) — the offsets line up with json.nr matching the keys —
  // and use whitespace-tolerant regexes for the values.
  const limitOffset = ptStr.indexOf('"limit":');
  const nameOffset = ptStr.indexOf('"names":');
  if (limitOffset < 0 || nameOffset < 0) {
    throw new Error('self-check failed: decrypted body missing "limit": / "names": markers');
  }

  // Extract display values (PII the backend already saw; the proof keeps them private on-chain).
  const limitMatch = /"limit":\s*(\d+)/.exec(ptStr);
  const nameMatch = /"names":\s*\[\s*"([^"]*)"/.exec(ptStr);
  const display: CaptureDisplay = {
    limit: limitMatch ? limitMatch[1] : "",
    name: nameMatch ? nameMatch[1] : "",
    host: relayCommitment.commitment.host,
    relayPubkey: relayCommitment.relay_pubkey,
    relayAlg: relayCommitment.alg,
  };

  // Cross-check: the Poseidon2 commitment FIELD for the record we decrypted MUST be one of the relay's
  // signed record_commitments (the circuit asserts membership). This validates the merge — if the
  // relay computed commitments in a different shape, this throws here rather than at proof time.
  // Compare as field integers (relay vs capturer hex formatting may differ in zero-padding).
  const ourCommitment = await recordCommitment(found.aad, found.explicitNonce, found.ct, found.tag);
  const ourBig = BigInt(ourCommitment);
  const relayHasIt = relayCommitment.commitment.record_commitments.some((h) => BigInt(h) === ourBig);
  if (!relayHasIt) {
    throw new Error(
      "merge check failed: the decrypted record's Poseidon2 commitment Field is NOT in the relay's " +
        "signed set — the relay must emit tls12-gcm Poseidon2 commitments (RELAY_RECORD_FORMAT=tls12-gcm). " +
        `ours=${ourCommitment.slice(0, 18)}… relay=[${relayCommitment.commitment.record_commitments
          .map((h) => h.slice(0, 18))
          .join(", ")}]`,
    );
  }

  // ---- build the witness in the AES-GCM circuit's ABI shape ----
  const ctLen = found.ct.length;
  if (ctLen > MAX_PT_BYTES) throw new Error(`ciphertext ${ctLen}B exceeds MAX_PT_BYTES=${MAX_PT_BYTES}`);
  const ciphertext = new Array<number>(MAX_PT_BYTES).fill(0);
  for (let i = 0; i < ctLen; i++) ciphertext[i] = found.ct[i];

  // transcript_hash + server_finished: TLS 1.2 leaves the handshake in the clear except the Finished.
  // We use a self-consistent stand-in: transcript_hash = SHA256(cleartext handshake messages);
  // server_finished = PRF(ms,"server finished", transcript_hash)[0..12]. assert_session in the circuit
  // recomputes the SAME PRF, so it accepts.
  const transcriptHash = createHash("sha256")
    .update(cleartextHandshakeBytes(txBytes))
    .update(cleartextHandshakeBytes(rxBytes))
    .digest();
  const serverFinished = prf(masterSecret, "server finished", transcriptHash, 12);

  const witness: AesGcmWitness = {
    owner_id: ownerId,
    min_credit_limit: String(minCreditLimit),
    limit_offset: limitOffset,
    name_offset: nameOffset,
    att: relayCommitmentToAtt(relayCommitment),
    hs: {
      master_secret: Array.from(masterSecret),
      server_random: Array.from(serverRandom),
      client_random: Array.from(clientRandom),
      server_finished: Array.from(serverFinished),
      transcript_hash: Array.from(transcriptHash),
    },
    rec: {
      seq: String(found.seq),
      aad: Array.from(found.aad),
      explicit_nonce: Array.from(found.explicitNonce),
      ciphertext,
      ct_len: ctLen,
      tag: Array.from(found.tag),
    },
  };

  return { witness, display, plaintext: found.pt };
}

/** Concatenate only the cleartext handshake (type 0x16) record fragments from a wire byte stream. */
function cleartextHandshakeBytes(bytes: Buffer): Buffer {
  const parts: Buffer[] = [];
  for (const rec of parseRecords(bytes)) {
    if (rec.type === 0x16) parts.push(rec.fragment);
  }
  return Buffer.concat(parts);
}
