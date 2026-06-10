# blind-relay — key-blind WebSocket↔TCP relay (the notary)

**The trust anchor of the blind-relay design**
(option 1; M4 — relay-attested SNI). A tiny WebSocket↔TCP relay that a browser
prover connects to. It accepts a WebSocket connection, reads a "connect" frame
naming a target `host:port`, opens a raw TCP socket to that target, and **pipes
bytes verbatim in both directions**.

It is **KEY-BLIND**: it only ever sees ChaCha20-Poly1305 ciphertext / TLS
records — never keys, never plaintext. As a side effect it acts as a notary:

- splits the **server→client (s2c)** byte stream into TLS records and computes a
  **per-record commitment** with the SAME formula the circuit uses for the record
  it decrypts:

      rec_commit = SHA256( header[5] ‖ tag[16] ‖ SHA256(ciphertext) )

  where the TLS record = `header[5]` (opaque_type ‖ legacy_version ‖ 2-byte
  length) followed by `fragment[length]`, and ciphertext = fragment minus its
  trailing 16-byte Poly1305 tag. The relay can't tell handshake records from
  app-data (no keys) — it commits to **all** s2c records (bounded to
  `MAX_RECORDS = 8`, matching the circuit);
- reads the **SNI** from the cleartext TLS 1.3 ClientHello it forwards (the
  ClientHello is unencrypted; we parse the `server_name` extension) — the
  "relay-attested SNI" — and uses it (or the dialed hostname for an IP target) as
  the committed `host`;
- on close, produces a **signed commitment** `{ host, target, record_commitments,
  n_records, time }`, signs `SHA256(host[64] ‖ record_commitments[8·32] ‖
  le64(time))` with the **secp256k1** relay key, and exposes it three ways: logs
  it, writes it to a file, and sends it back over the WS as a final control frame.

This is TLSNotary "proxy mode," feeding the `ciphertext_attestation` circuit: the
circuit's `ct_commitment` (for the response record it decrypts) must be a member
of the relay's `record_commitments`, and the circuit verifies the relay's
secp256k1 signature over the host + record set. So the relay's signature pins
"the record the prover proved over is one that really transited to `host` at T."

### Why secp256k1 (M4-load-bearing)

The circuit verifies the relay's signature with its existing
`std::ecdsa_secp256k1` gadget, so the relay MUST sign with secp256k1 and produce a
raw 64-byte (r‖s), low-s signature over the 32-byte SHA-256 binding hash (the
gadget verifies the hash directly — it does not re-hash). `src/relay-key.ts`
implements secp256k1 with BigInt (no new dependency) and uses dev key **d = 1**,
whose public key is the generator **G** — exactly the placeholder the circuit
pins (`RELAY_PUBKEY_X/Y` in `../aes_gcm/zktls_credit_attestation/lib/src/attestation.nr`).
Replace BOTH the relay key and the circuit's pinned coordinates before production.

## Requirements

- Node ≥ 22 (uses `--experimental-strip-types` to run TypeScript directly; the
  only dependency is `ws`).

```sh
npm install
```

## Run the relay

```sh
npm run relay
# or: node --experimental-strip-types src/relay.ts
```

Configuration (env vars):

| var | default | meaning |
|---|---|---|
| `RELAY_HOST` | `127.0.0.1` | WS listen host |
| `RELAY_PORT` | `9443` | WS listen port |
| `RELAY_DEFAULT_TARGET` | `127.0.0.1:8443` | dial target if a connect frame omits one (use `plaid.com:443` for prod) |
| `RELAY_COMMIT_DIR` | `./commitments` | where signed commitment JSON files are written |

In production the browser would point a `wss://` endpoint here (TLS-terminate the
WS in front, e.g. behind nginx) and connect with `target: "plaid.com:443"`.

## WS message protocol

All control frames are TEXT (UTF-8 JSON); all data frames are BINARY (raw TLS
bytes, forwarded verbatim).

1. **connect** (client→relay, TEXT, must be the FIRST frame):
   ```json
   {"type":"connect","target":"plaid.com:443"}
   ```
   `target` is optional; omitted ⇒ `RELAY_DEFAULT_TARGET`. The relay dials it.

2. **ready** (relay→client, TEXT, after the TCP connect succeeds):
   ```json
   {"type":"ready","target":"plaid.com:443"}
   ```
   The client should wait for this before sending data (or buffer until it).

3. **data** (both directions, BINARY): raw TLS record bytes, piped verbatim. The
   relay splits the s2c stream into TLS records (for per-record commitments) and
   parses the SNI from the first client→server bytes (the ClientHello).

4. **close** (client→relay, TEXT): the client is done and wants its commitment.
   ```json
   {"type":"close"}
   ```
   A clean half-close substitute (the WS API has no half-close). The relay also
   emits the commitment automatically when the target's TCP side closes (the
   normal end of a `Connection: close` TLS response).

5. **commitment** (relay→client, TEXT, the final frame — see format below).

6. **error** (relay→client, TEXT): `{"type":"error","message":"..."}`.

## Commitment format + signing key

The final frame the relay sends (and the JSON it writes to `RELAY_COMMIT_DIR`):

```json
{
  "type": "commitment",
  "commitment": {
    "host": "production.plaid.com",
    "target": "production.plaid.com:443",
    "record_commitments": ["<hex 32-byte rec_commit>", "..."],
    "n_records": 4,
    "time": 1780996651
  },
  "alg": "secp256k1",
  "relay_pubkey": "<64-byte raw X‖Y secp256k1 public key, hex>",
  "signature": "<64-byte raw r‖s low-s secp256k1 signature over the binding hash, hex>"
}
```

- **Signed preimage** (the FIXED-LAYOUT 328-byte buffer the circuit reconstructs):
  `host[64] ‖ record_commitments[8·32] ‖ le64(time)` — host UTF-8 zero-padded,
  unused record slots zero. The relay signs `SHA256(preimage)`. See
  `serializeForSigning` / `bindingHash` in `src/commitment.ts`; the circuit's
  `binding_hash` in `attestation.nr` builds the identical buffer.
- **Signing key**: secp256k1 (`src/relay-key.ts`). **PLACEHOLDER DEV KEY** — d = 1
  ⇒ public key = G, the coordinates the circuit pins, so the relay's signatures
  validate against the unmodified circuit during development. It is **not secret**
  and **MUST be replaced** with a real, protected key (and the circuit's pinned
  `RELAY_PUBKEY_X/Y` updated to match) before the relay attests anything a
  verifier relies on.

## Validate without a browser

Two paths, both don't need the browser.

### (a) Automated test (echo target; asserts hashes + SNI + signature)

```sh
npm test
```

Starts the relay on a port, drives it from a Node WS client to a local TCP server
that returns well-formed s2c TLS records, sends a synthetic ClientHello + payload,
then asserts: s2c bytes relayed verbatim, the relay's per-record commitments equal
independently-computed ones (the circuit formula), `n_records` matches,
`host == "production.plaid.com"`, `target` matches, `alg == "secp256k1"`, and the
secp256k1 commitment signature verifies under the relay public key over the
binding hash. (11 assertions.)

### (b) Real TLS through the relay

WebSocket clients connect to the relay directly. Two consumers exist:

- **Option-2b live Plaid path (TLS 1.2 / AES-128-GCM):** the backend's in-process
  Node capturer (`app/server/capture_tls12.ts`) opens a WebSocket to the relay,
  sends `{type:"connect",target}`, and runs TLS 1.2 over the tunnel. Start the
  relay with `RELAY_RECORD_FORMAT=tls12-gcm` so its per-record commitments use the
  AES-GCM circuit's shape. Headless test target: `zktls-poc/mock-plaid-tls12`
  (TLS 1.2 + ECDHE-RSA-AES128-GCM-SHA256).

  ```
  capture_tls12.ts  --WS-->  relay (:9443)  --TCP-->  mock-plaid-tls12 (:8444) | sandbox.plaid.com:443
  ```

  ```sh
  # terminal 1 — headless TLS1.2/AES-GCM mock Plaid
  ( cd ../mock-plaid-tls12 && MOCK_TLS12_PORT=8444 npm start )      # 127.0.0.1:8444
  # terminal 2 — the relay in AES-GCM commitment mode
  RELAY_RECORD_FORMAT=tls12-gcm RELAY_DEFAULT_TARGET=127.0.0.1:8444 npm run relay   # ws :9443
  # terminal 3 — the backend (in-process Node capturer)
  ( cd ../../app/server && RELAY_TARGET=127.0.0.1:8444 CAPTURE_REJECT_UNAUTHORIZED=0 node backend.ts )
  # then: curl -XPOST localhost:8789/api/plaid/capture -d '{}'
  ```

- **ChaCha / TLS 1.3 reference path:** any WS client that speaks the same connect
  protocol (e.g. a browser holding the TLS keys) can drive the relay in its
  default `tls13-chacha` commitment mode.

### Validation results (this build)

- **automated `npm test`**: 11 assertions pass — s2c TLS records relayed verbatim
  (including across a split-write record boundary), the relay's per-record
  commitments match independently-computed ones (the circuit's
  `SHA256(header ‖ tag ‖ SHA256(ct))` formula), `n_records`, `host`, `target`,
  `alg=secp256k1`, and a verifying secp256k1 signature over the binding hash.
- **circuit cross-check**: the relay's fixed-layout signing preimage (`host[64] ‖
  record_commitments[8·32] ‖ le64(time)`) and d=1 secp256k1 key match the
  circuit's `binding_hash` + pinned `RELAY_PUBKEY` (generator G); a coherent
  synthetic witness whose response record is a member of the relay's
  `record_commitments` SOLVES `aztec-nargo execute` and a full UltraHonk proof
  verifies (see `../aes_gcm/zktls_credit_attestation`).
- **note**: when the target is an IP literal (`127.0.0.1`), TLS clients omit SNI
  per RFC 6066, so the relay falls back to the dialed hostname for `host` — which
  will NOT equal the pinned `production.plaid.com`. The pinned-host check only
  passes for a real Plaid connection (or a test ClientHello carrying that SNI).

## Server-authentication caveat (honest scope)

A key-blind relay **cannot read the server's certificate**: in TLS 1.3 the cert
is encrypted under the handshake key, which only the browser holds. So "the bytes
went to plaid.com" is only as strong as the relay's view of the destination —
the **SNI it parsed** and the **host:port it dialed**. The relay is therefore
**trusted for destination, blind for content**:

- **Content privacy is unconditional** — the relay literally cannot decrypt
  (it has no keys); everything it sees and hashes is ChaCha20-Poly1305 ciphertext.
- **Server identity is a small, explicit trust assumption** — "I connected to the
  real plaid.com." This is the sketch's **option 1** (relay-attested SNI). It is
  strictly better than the current plaintext attestor (which sees everything),
  and the SNI is, additionally, *self-reported by the prover's own ClientHello*:
  the relay attests the SNI it observed and the address it dialed, not a verified
  cert chain. Stronger binding (in-browser cert verification bound into the
  attestation, or MPC-TLS) is sketch options 2/3 — out of scope for M1.

## Files

- `src/relay.ts` — the relay server (WS↔TCP pipe, s2c record splitting, SNI,
  commitment).
- `src/sni.ts` — TLS 1.3 ClientHello `server_name` parser.
- `src/relay-key.ts` — the secp256k1 dev notary key (sign / verify / pubkey).
- `src/commitment.ts` — commitment shapes (TLS1.3-ChaCha `recordCommitment` +
  TLS1.2-GCM `recordCommitmentTls12Gcm`), TLS record splitter, fixed-layout
  signing serialization (matches the circuit).
- `test/relay.test.ts` — automated validation.
