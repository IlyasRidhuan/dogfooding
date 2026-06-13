// Key-blind WebSocket<->TCP relay — the notary.
//
// Accepts a WebSocket connection from a browser (the prover), reads one JSON
// "connect" control frame naming a target host:port, opens a raw TCP socket to
// it, and pipes bytes VERBATIM in both directions. It is KEY-BLIND: it only ever
// sees AES-128-GCM / TLS 1.2 ciphertext / records, never keys or plaintext.
//
// Side effects (the notary's job — relay-attested SNI):
//   - split the server->client (s2c) byte stream into TLS records and compute a
//     per-record commitment FIELD = Poseidon2([pack_be(aad), pack_be(nonce),
//     pack_be(tag), poseidon2_bytes(ct)]) (the SAME formula the circuit uses);
//   - parse the SNI from the cleartext TLS ClientHello it forwards;
//   - on close, sign the Poseidon2 message Field bindingMessage(host,
//     record_commitments, time) with the Schnorr-Grumpkin-Poseidon2 relay key,
//     log it, write it to a file, and send it back over the WS as a final
//     "commitment" control frame.
//
// WS message protocol (see README.md for the full spec):
//   1. connect frame (TEXT/JSON, first message):
//        {"type":"connect","target":"host:port"}   // target optional -> default
//   2. data frames (BINARY, both directions): raw TLS bytes, piped verbatim.
//   3. ready frame (TEXT/JSON, relay->client, after TCP connect):
//        {"type":"ready","target":"host:port"}
//   4. commitment frame (TEXT/JSON, relay->client, on close):
//        {"type":"commitment","commitment":{...},"alg":...,"relay_pubkey":...,"signature":...}
//   5. error frame (TEXT/JSON, relay->client):
//        {"type":"error","message":"..."}

import { createConnection, type Socket } from "node:net";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, WebSocket } from "ws";

import { parseSniFromClientHello } from "./sni.ts";
import {
  signCommitment,
  recordCommitmentTls12Gcm,
  RecordSplitter,
  MAX_RECORDS,
  type SignedCommitment,
} from "./commitment.ts";
import { publicKeyHex, KEY_ALGORITHM } from "./relay-key.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));

const LISTEN_HOST = process.env.RELAY_HOST ?? "127.0.0.1";
const LISTEN_PORT = Number(process.env.RELAY_PORT ?? 9443);
// Default dial target if a connect frame omits one. For the REAL option-2b run set
// RELAY_DEFAULT_TARGET=sandbox.plaid.com:443; 127.0.0.1:8443 is the local mock-server for testing.
const DEFAULT_TARGET = process.env.RELAY_DEFAULT_TARGET ?? "127.0.0.1:8443";
// Where signed commitments are written (one file per connection).
const COMMIT_DIR = process.env.RELAY_COMMIT_DIR ?? join(__dirname, "..", "commitments");
// Per-record commitment shape. Only "tls12-gcm" is supported: the AES-128-GCM / TLS 1.2 Plaid path,
// committing rec_commit = Poseidon2([pack_be(aad13), pack_be(nonce8), pack_be(tag16),
// poseidon2_bytes(ct)]) and signing the Poseidon2 message Field with Schnorr-Grumpkin-Poseidon2. The
// relay stays key-blind (it reads only record framing). The legacy TLS1.3-ChaCha / SHA-256 / ECDSA
// shape was removed in the Schnorr-Poseidon2 migration.
const RECORD_FORMAT = process.env.RELAY_RECORD_FORMAT ?? "tls12-gcm";

interface ConnState {
  target: string;
  s2c: RecordSplitter; // server -> client (target -> browser): split into TLS records
  bytesC2s: number;
  bytesS2c: number;
  sni: string | null;
  // First-bytes buffer for ClientHello SNI parse (bounded; SNI is near the start).
  clientHelloPrefix: Buffer[];
  clientHelloLen: number;
  sniParsed: boolean;
  closed: boolean;
}

const SNI_PREFIX_CAP = 16 * 1024; // ClientHello (with SNI) is well under this.

function parseTarget(target: string): { host: string; port: number } {
  // Support "host:port"; bare host defaults to :443. IPv6 not needed.
  const idx = target.lastIndexOf(":");
  if (idx === -1) return { host: target, port: 443 };
  const host = target.slice(0, idx);
  const port = Number(target.slice(idx + 1));
  return { host, port: Number.isFinite(port) ? port : 443 };
}

function sendJson(ws: WebSocket, obj: unknown): void {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
}

async function buildCommitment(st: ConnState): Promise<SignedCommitment> {
  // host = the relay-attested SNI if we parsed one, else the dialed hostname (an
  // IP-literal target has no SNI). The circuit pins this against the Plaid host.
  const host = st.sni ?? st.target.split(":")[0];
  const allRecords = st.s2c.done();

  if (RECORD_FORMAT !== "tls12-gcm") {
    throw new Error(`unsupported RELAY_RECORD_FORMAT=${RECORD_FORMAT} (only tls12-gcm is supported)`);
  }
  // TLS 1.2 / AES-GCM: the s2c AEAD sequence number resets to 0 at the FIRST record after the
  // server ChangeCipherSpec (type 0x14) and increments for EVERY encrypted record thereafter,
  // REGARDLESS of content type (the encrypted Finished is type 0x16 seq 0; the HTTP response is
  // type 0x17 seq 1; a trailing alert is type 0x15 seq 2). We commit to each encrypted record under
  // its true AEAD seq — the SAME numbering the Node capturer uses — so the prover's response record
  // (seq 1) is in the set. The relay stays key-blind (it reads only the record framing).
  const encrypted: Buffer[] = [];
  let sawCcs = false;
  for (const rec of allRecords) {
    if (rec[0] === 0x14) {
      sawCcs = true;
      continue;
    }
    if (sawCcs) encrypted.push(rec);
  }
  const committed = encrypted.slice(0, MAX_RECORDS);
  if (encrypted.length > MAX_RECORDS) {
    console.warn(
      `[relay] ${encrypted.length} encrypted s2c records exceeds circuit MAX_RECORDS=${MAX_RECORDS}; ` +
        `committing to the first ${MAX_RECORDS} (the prover's response record must be among them)`,
    );
  }
  const record_commitments = await Promise.all(
    committed.map((rec, seq) => recordCommitmentTls12Gcm(rec, seq)),
  );
  return signCommitment({
    host,
    target: st.target,
    record_commitments,
    n_records: record_commitments.length,
    time: Math.floor(Date.now() / 1000),
  });
}

async function main(): Promise<void> {
  // Compute the relay pubkey (warms the v5 bb.js wasm) BEFORE we start listening, then log "listening"
  // only once the WS server is actually bound — so a client waiting on the "listening" line never races
  // ahead of the bind.
  const notaryPub = await publicKeyHex();
  const wss = new WebSocketServer({ host: LISTEN_HOST, port: LISTEN_PORT });

  wss.on("listening", () => {
    console.log(
      `[relay] listening ws://${LISTEN_HOST}:${LISTEN_PORT}  default-target=${DEFAULT_TARGET}`,
    );
    console.log(`[relay] notary key: ${KEY_ALGORITHM} pub=${notaryPub} (DEV placeholder)`);
    console.log(`[relay] record-commitment format: ${RECORD_FORMAT}`);
  });

  wss.on("connection", (ws: WebSocket) => {
    let tcp: Socket | null = null;
    let st: ConnState | null = null;

    // Emit the signed commitment exactly once (on first close of either side).
    let committed = false;
    const finalize = async (): Promise<void> => {
      if (committed || !st) return;
      committed = true;
      st.closed = true;
      const signed = await buildCommitment(st);
      console.log(
        `[relay] commitment target=${signed.commitment.target} host=${signed.commitment.host} ` +
          `n_records=${signed.commitment.n_records} (c2s=${st.bytesC2s}B s2c=${st.bytesS2c}B) ` +
          `record_commitments=[${signed.commitment.record_commitments
            .map((h) => h.slice(0, 12))
            .join(", ")}]`,
      );
      // Persist to a file (best-effort).
      try {
        mkdirSync(COMMIT_DIR, { recursive: true });
        const fname = join(
          COMMIT_DIR,
          `commitment-${signed.commitment.time}-${process.pid}-${Math.random()
            .toString(36)
            .slice(2, 8)}.json`,
        );
        writeFileSync(fname, JSON.stringify(signed, null, 2));
        console.log(`[relay] wrote ${fname}`);
      } catch (e) {
        console.error(`[relay] failed to write commitment file: ${(e as Error).message}`);
      }
      // Send it back to the browser as the final control frame.
      sendJson(ws, signed);
    };

    ws.on("message", (data: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) => {
      // First message must be the JSON connect control frame.
      if (!st) {
        let frame: { type?: string; target?: string };
        try {
          frame = JSON.parse(Buffer.isBuffer(data) ? data.toString("utf8") : String(data));
        } catch {
          sendJson(ws, { type: "error", message: "first frame must be JSON connect" });
          ws.close();
          return;
        }
        if (frame.type !== "connect") {
          sendJson(ws, { type: "error", message: "first frame must be {type:'connect'}" });
          ws.close();
          return;
        }
        const target = frame.target ?? DEFAULT_TARGET;
        st = {
          target,
          s2c: new RecordSplitter(),
          bytesC2s: 0,
          bytesS2c: 0,
          sni: null,
          clientHelloPrefix: [],
          clientHelloLen: 0,
          sniParsed: false,
          closed: false,
        };
        const { host, port } = parseTarget(target);
        tcp = createConnection({ host, port }, () => {
          console.log(`[relay] dialed ${host}:${port}`);
          sendJson(ws, { type: "ready", target });
        });

        // server -> client: hash + forward verbatim.
        tcp.on("data", (chunk: Buffer) => {
          // Drop bytes that arrive after the commitment was finalized.
          if (!st || st.closed) return;
          st.s2c.push(chunk); // split into TLS records for per-record commitments
          st.bytesS2c += chunk.length;
          if (ws.readyState === WebSocket.OPEN) ws.send(chunk, { binary: true });
        });
        tcp.on("error", (e: Error) => {
          console.error(`[relay] tcp error: ${e.message}`);
          sendJson(ws, { type: "error", message: `tcp: ${e.message}` });
          void finalize()
            .catch((err) => console.error(`[relay] finalize error: ${(err as Error).message}`))
            .finally(() => {
              if (ws.readyState === WebSocket.OPEN) ws.close();
            });
        });
        tcp.on("close", () => {
          void finalize()
            .catch((e) => console.error(`[relay] finalize error: ${(e as Error).message}`))
            .finally(() => {
              if (ws.readyState === WebSocket.OPEN) ws.close();
            });
        });
        return;
      }

      // Subsequent non-binary frames are client->relay control frames. The only
      // one defined is {type:"close"}: the client is done sending and wants the
      // signed commitment back BEFORE the socket closes (a clean half-close
      // substitute, since the WS API has no half-close). In normal TLS use the
      // commitment is also emitted when the target's TCP side closes.
      if (!isBinary) {
        try {
          const frame = JSON.parse(Buffer.isBuffer(data) ? data.toString("utf8") : String(data));
          if (frame.type === "close") {
            // Finalize (sign + send the commitment frame) BEFORE closing the WS, else the frame is
            // dropped on the closing socket. finalize is async (Poseidon2 + Schnorr).
            void finalize()
              .catch((e) => console.error(`[relay] finalize error: ${(e as Error).message}`))
              .finally(() => {
                if (tcp && !tcp.destroyed) tcp.destroy();
                ws.close();
              });
          }
        } catch {
          /* ignore malformed control frame */
        }
        return;
      }
      if (st.closed) return; // commitment finalized
      const chunk = Buffer.isBuffer(data)
        ? data
        : Array.isArray(data)
          ? Buffer.concat(data)
          : Buffer.from(data as ArrayBuffer);

      st.bytesC2s += chunk.length; // c2s bytes are not committed (only s2c records are)

      // Accumulate the start of the c2s stream to parse the ClientHello SNI.
      if (!st.sniParsed && st.clientHelloLen < SNI_PREFIX_CAP) {
        st.clientHelloPrefix.push(chunk);
        st.clientHelloLen += chunk.length;
        const prefix = Buffer.concat(st.clientHelloPrefix);
        const sni = parseSniFromClientHello(prefix);
        if (sni !== null) {
          st.sni = sni;
          st.sniParsed = true;
          st.clientHelloPrefix = []; // free
          console.log(`[relay] relay-attested SNI: ${sni}`);
        } else if (st.clientHelloLen >= SNI_PREFIX_CAP) {
          st.sniParsed = true; // give up; leave sni null
          st.clientHelloPrefix = [];
        }
      }

      if (tcp && !tcp.destroyed) tcp.write(chunk);
    });

    ws.on("close", () => {
      void finalize().catch((e) => console.error(`[relay] finalize error: ${(e as Error).message}`));
      if (tcp && !tcp.destroyed) tcp.destroy();
    });
    ws.on("error", (e: Error) => {
      console.error(`[relay] ws error: ${e.message}`);
      void finalize().catch((e) => console.error(`[relay] finalize error: ${(e as Error).message}`));
      if (tcp && !tcp.destroyed) tcp.destroy();
    });
  });

  wss.on("error", (e: Error) => {
    console.error(`[relay] server error: ${e.message}`);
  });
}

main().catch((e) => {
  console.error(`[relay] fatal: ${(e as Error).message}`);
  process.exit(1);
});
