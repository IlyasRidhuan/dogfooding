// Automated validation for the blind relay (no browser needed).
//
// Covers (relay-attested SNI, Schnorr-Grumpkin-Poseidon2 + per-record commitments):
//  1. SNI parse from a hand-built TLS 1.3 ClientHello (and a non-CH buffer -> null).
//  2. End-to-end correctness: a node WS client drives the relay to a local TCP
//     server that sends back a ChangeCipherSpec + well-formed encrypted s2c TLS
//     records; asserts the relay's per-record Poseidon2 commitment FIELDS match
//     independently-computed ones (same formula the circuit uses), the record
//     count, and the relay-attested SNI/host.
//  3. The Schnorr-Grumpkin-Poseidon2 commitment signature verifies under the relay
//     public key over the Poseidon2 binding message Field.
//
// Run: node --experimental-strip-types test/relay.test.ts
// (Relay is started in-process on an ephemeral port via a child process.)

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer, type Socket, type AddressInfo } from "node:net";
import { spawn, type ChildProcess } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";

import { parseSniFromClientHello } from "../src/sni.ts";
import { recordCommitmentTls12Gcm, bindingMessageFor } from "../src/commitment.ts";
import { verifyMessage, publicKeyHex } from "../src/relay-key.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));

let passed = 0;
function ok(name: string): void {
  console.log(`  ok - ${name}`);
  passed++;
}

/** Build a minimal valid TLS 1.3 ClientHello record carrying SNI `host`. */
function buildClientHello(host: string): Buffer {
  const hostBuf = Buffer.from(host, "ascii");
  // server_name extension data: list_len(2) | name_type(1)=0 | name_len(2) | host
  const snList = Buffer.concat([
    u16(hostBuf.length + 3),
    Buffer.from([0x00]),
    u16(hostBuf.length),
    hostBuf,
  ]);
  const sniExt = Buffer.concat([u16(0x0000), u16(snList.length), snList]);
  const extensions = sniExt; // one extension is enough for the parser
  const extBlock = Buffer.concat([u16(extensions.length), extensions]);

  const body = Buffer.concat([
    u16(0x0303), // client_version (legacy)
    randomBytes(32), // random
    Buffer.from([0x00]), // session_id len = 0
    u16(2),
    Buffer.from([0x13, 0x03]), // cipher_suites: TLS_CHACHA20_POLY1305_SHA256
    Buffer.from([0x01, 0x00]), // compression_methods: len=1, null
    extBlock,
  ]);

  const hs = Buffer.concat([
    Buffer.from([0x01]), // ClientHello
    u24(body.length),
    body,
  ]);
  const record = Buffer.concat([
    Buffer.from([0x16, 0x03, 0x01]), // handshake, legacy version
    u16(hs.length),
    hs,
  ]);
  return record;
}

function u16(n: number): Buffer {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(n);
  return b;
}
function u24(n: number): Buffer {
  const b = Buffer.alloc(3);
  b.writeUIntBE(n, 0, 3);
  return b;
}

async function testSniParsing(): Promise<void> {
  const ch = buildClientHello("localhost");
  assert.equal(parseSniFromClientHello(ch), "localhost");
  ok("SNI parsed from synthetic ClientHello (localhost)");

  const ch2 = buildClientHello("production.plaid.com");
  assert.equal(parseSniFromClientHello(ch2), "production.plaid.com");
  ok("SNI parsed (production.plaid.com)");

  // Parsing from a split prefix (first few bytes only) should not crash.
  assert.equal(parseSniFromClientHello(ch.subarray(0, 10)), null);
  ok("partial ClientHello prefix -> null (no crash)");

  // Application-data record (type 0x17) is not a ClientHello.
  assert.equal(parseSniFromClientHello(Buffer.from([0x17, 0x03, 0x03, 0x00, 0x05])), null);
  ok("non-handshake record -> null");
}

function startRelay(port: number): Promise<ChildProcess> {
  const relayPath = join(__dirname, "..", "src", "relay.ts");
  const child = spawn("node", ["--experimental-strip-types", relayPath], {
    env: {
      ...process.env,
      RELAY_PORT: String(port),
      RELAY_HOST: "127.0.0.1",
      RELAY_COMMIT_DIR: join(__dirname, "..", "commitments"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  return new Promise((resolve, reject) => {
    const onData = (d: Buffer) => {
      if (d.toString().includes("listening")) {
        child.stdout!.off("data", onData);
        resolve(child);
      }
    };
    child.stdout!.on("data", onData);
    child.stderr!.on("data", (d: Buffer) => process.stderr.write(`[relay] ${d}`));
    child.on("error", reject);
    setTimeout(() => reject(new Error("relay did not start in time")), 5000);
  });
}

/** Build a synthetic TLS application-data record (type 0x17) with a `ctLen`-byte
 *  ciphertext + a 16-byte trailing tag (so fragment = ctLen + 16). */
function buildRecord(ctLen: number, seed: number): Buffer {
  const ct = Buffer.alloc(ctLen);
  for (let i = 0; i < ctLen; i++) ct[i] = (i * 7 + seed) & 0xff;
  const tag = Buffer.alloc(16);
  for (let i = 0; i < 16; i++) tag[i] = (i * 13 + seed) & 0xff;
  const fragment = Buffer.concat([ct, tag]);
  return Buffer.concat([Buffer.from([0x17, 0x03, 0x03]), u16(fragment.length), fragment]);
}

/** TCP server that, on connect, sends a fixed set of well-formed s2c TLS records
 *  (split arbitrarily across writes to exercise the relay's record splitter). */
function startRecordServer(records: Buffer[]): Promise<{ port: number; close: () => void }> {
  return new Promise((resolve) => {
    const srv = createServer((sock: Socket) => {
      const all = Buffer.concat(records);
      // Write in two chunks at an offset that splits a record boundary, to test
      // the streaming splitter reassembles correctly.
      const mid = Math.floor(all.length / 2) + 3;
      sock.write(all.subarray(0, mid));
      setTimeout(() => sock.write(all.subarray(mid)), 50);
      sock.on("data", () => {}); // ignore c2s
    });
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as AddressInfo).port;
      resolve({ port, close: () => srv.close() });
    });
  });
}

async function testEndToEnd(): Promise<void> {
  const relayPort = 19443;
  const relay = await startRelay(relayPort);

  // A ChangeCipherSpec (type 0x14) then three encrypted s2c records (AEAD seq 0,1,2). The relay's
  // tls12-gcm path starts the AEAD seq at the first record AFTER the CCS, committing each under its seq.
  const ccs = Buffer.from([0x14, 0x03, 0x03, 0x00, 0x01, 0x01]);
  const encRecords = [buildRecord(80, 1), buildRecord(186, 2), buildRecord(40, 3)];
  const records = [ccs, ...encRecords];
  const server = await startRecordServer(records);

  try {
    const clientHello = buildClientHello("production.plaid.com");
    const payload = randomBytes(512);

    const ws = new WebSocket(`ws://127.0.0.1:${relayPort}`);
    const recvChunks: Buffer[] = [];
    let commitment: any = null;

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("e2e timeout")), 8000);

      ws.on("open", () => {
        ws.send(JSON.stringify({ type: "connect", target: `127.0.0.1:${server.port}` }));
      });

      ws.on("message", (data: Buffer, isBinary: boolean) => {
        if (isBinary) {
          recvChunks.push(data);
          return;
        }
        const msg = JSON.parse(data.toString("utf8"));
        if (msg.type === "ready") {
          ws.send(clientHello, { binary: true });
          ws.send(payload, { binary: true });
          // Give the server time to send all records (it splits across two writes
          // 50ms apart), then ask the relay for the commitment.
          setTimeout(() => ws.send(JSON.stringify({ type: "close" })), 400);
        } else if (msg.type === "commitment") {
          commitment = msg;
        } else if (msg.type === "error") {
          clearTimeout(timer);
          reject(new Error(`relay error: ${msg.message}`));
        }
      });

      ws.on("close", () => {
        clearTimeout(timer);
        resolve();
      });
      ws.on("error", reject);
    });

    // All s2c record bytes were relayed verbatim.
    const received = Buffer.concat(recvChunks);
    const expectS2c = Buffer.concat(records);
    assert.ok(received.equals(expectS2c), "s2c bytes relayed verbatim");
    ok("server->client TLS records relayed verbatim");

    assert.ok(commitment, "commitment received");
    ok("final commitment frame received over WS");

    assert.equal(commitment.alg, "schnorr-grumpkin-poseidon2", "alg");
    ok("commitment alg = schnorr-grumpkin-poseidon2");

    // Per-record Poseidon2 commitment FIELDS match the circuit's formula, in seq order (post-CCS).
    const expectCommits = await Promise.all(
      encRecords.map((rec, seq) => recordCommitmentTls12Gcm(rec, seq)),
    );
    assert.equal(commitment.commitment.n_records, encRecords.length, "n_records");
    // compare as field integers (hex zero-padding may differ).
    assert.deepEqual(
      commitment.commitment.record_commitments.map((h: string) => BigInt(h).toString()),
      expectCommits.map((h) => BigInt(h).toString()),
      "record_commitments",
    );
    ok("relay per-record Poseidon2 commitments match independently-computed (circuit formula)");

    assert.equal(commitment.commitment.host, "production.plaid.com", "host");
    ok("relay-attested host = production.plaid.com (from forwarded ClientHello SNI)");

    assert.equal(commitment.commitment.target, `127.0.0.1:${server.port}`, "target");
    ok("commitment target = dialed host:port");

    // Schnorr-Grumpkin-Poseidon2 signature verifies under the relay pubkey over the message Field.
    assert.equal(commitment.relay_pubkey, await publicKeyHex(), "relay pubkey");
    const message = await bindingMessageFor(commitment.commitment);
    assert.equal("0x" + message.toString(16).padStart(64, "0"), commitment.message, "message field");
    const verified = await verifyMessage(
      message,
      { lo: BigInt(commitment.signature.s_lo), hi: BigInt(commitment.signature.s_hi) },
      { lo: BigInt(commitment.signature.e_lo), hi: BigInt(commitment.signature.e_hi) },
    );
    assert.ok(verified, "signature verifies");
    ok("Schnorr-Grumpkin-Poseidon2 commitment signature verifies under relay public key");
  } finally {
    server.close();
    relay.kill();
  }
}

async function main(): Promise<void> {
  console.log("# SNI parsing");
  await testSniParsing();
  console.log("# end-to-end relay (byte/hash/SNI/commitment)");
  await testEndToEnd();
  console.log(`\nALL PASS (${passed} assertions)`);
}

main().catch((e) => {
  console.error("\nTEST FAILED:", e);
  process.exit(1);
});
