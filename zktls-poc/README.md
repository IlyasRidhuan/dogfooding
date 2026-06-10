# zkTLS Plaid credit-check — Aztec 4.3.0

Prove an attested **credit-card limit ≥ a threshold without revealing the value**, plus a
**commitment to the account-holder's name**, as a Noir circuit that produces an **UltraHonk
proof**, recursively verified by `reputation`'s existing `verify_attestation`
(`verify_honk_proof`). The threshold is pinned in the VK, so each threshold is a **separate tier
circuit** (`tier_100` / `tier_1000` / `tier_10000`), each with its own VK hash; `reputation`
authorizes those VK hashes, so which tier a holder used stays hidden. The name commitment is
exposed so it can later be matched against a zkPassport-provided name.

Ported from [primus-labs/zktls-verification-noir](https://github.com/primus-labs/zktls-verification-noir)

- [hashcloak/zktls_aztec_demo](https://github.com/hashcloak/zktls_aztec_demo) (which target
  `4.2.0-aztecnr-rc.2`) to the **4.3.0 / nargo 1.0.0-beta.21** toolchain.

## Layout

The circuits are grouped by the AEAD they verify; shared libs + infra stay at the top level.

```
zktls-poc/
  aes_gcm/                  # TLS 1.2 / AES-128-GCM — the INTEGRATED, authorized path
    zktls_credit_attestation/ # Nargo workspace: lib/ (in-ZK AES-128-GCM decrypt + tag verify) + bin_tier_100/1000/10000 (one VK per threshold); 3 public inputs, drop-in for plaid_credit_check. THIS is the circuit the reputation contract authorizes.
    aes128_lib/             # AES-128 block cipher (FIPS-197) Noir lib, optimized for bb
    ghash_lib/              # GHASH (GF(2^128)) Noir lib, optimized for bb
  chacha/                   # TLS 1.3 / ChaCha20-Poly1305 — parallel circuit (not authorized)
    ciphertext_attestation/ # Nargo workspace: lib/ (in-ZK ChaCha20-Poly1305 decrypt) + bin_tier_100/1000/10000
    chacha20_lib/           # ChaCha20 stream cipher Noir lib, optimized for bb
  basic/                    # hash-attestation path (no in-ZK decryption)
    plaid_credit_check/     # Nargo workspace: lib/ (generic verify_credit_tier<MIN>) + tier_100/1000/10000 bins
    tls-attestor/           # self-hosted REAL-TLS fetcher -> Prover.toml (creds in app/server/.env)
  primus_att_verifier_lib/  # ported Primus attestation verifier (Noir lib): HASH path + COMMITMENT path; used by ALL three circuits
  tier-tree/                # builds the reputation tier Merkle root + per-tier sibling paths (app/src/aztec/tierTree.json) from the compiled tier circuits' vk_hashes
  blind-relay/              # the SEPARATE key-blind relay (notary): signs {host, record_commitments[], time} (secp256k1, dev key d=1/G). The backend's in-process Node capturer dials it over WS.
```

The integrated, contract-authorized circuit is `aes_gcm/zktls_credit_attestation` (real Plaid serves
TLS 1.2 / AES-128-GCM). The live app path tunnels the backend's authenticated Plaid POST through the
key-blind relay (`app/server/backend.ts POST /api/plaid/capture`) — see the "Backend-tunnelled
capture" section below. The Plaid creds live ONLY in `app/server/.env` (server-side, never a
`VITE_*` var).

## Status

| Piece                                                                | State                                                                                                                             |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `primus_att_verifier_lib` (hash + commitment paths) on 4.3.0         | ✅ compiles                                                                                                                       |
| `plaid_credit_check` tier circuits (workspace; one VK per threshold) | ✅ all 3 compile, **~83,863 gates** each (`aztec-bb gates`)                                                                       |
| `chacha/chacha20_lib` (ChaCha20 block + stream `encrypt`)            | ✅ compiles + 3 RFC-8439 tests pass; **12,382 gates/block** (`aztec-bb`)                                                          |
| `aes_gcm/zktls_credit_attestation` (INTEGRATED in-ZK AES-128-GCM)    | ✅ all 3 tier bins compile (`bin_tier_100/1000/10000`) + lib 26 tests pass; **~1,031,895 gates**. Trust anchor = an INDEPENDENT key-blind RELAY's secp256k1 sig over `{host, record_commitments, time}`; the circuit asserts the relay-attested host == pinned Plaid host and the decrypted record's commitment ∈ the relay's set (no prover self-signed key, no vacuous URL check). **SINGLE-ACCOUNT ONLY**. App proving path tier-aware (`app/.../proveCiphertext.ts`). Pending: registered relay key |
| `chacha/ciphertext_attestation` (parallel in-ZK ChaCha20-Poly1305)  | ✅ all 3 tier bins compile + lib tests pass; not authorized (real Plaid is TLS 1.2 / AES-GCM)                                     |
| Witness solved (ECDSA + URL + sha256 + threshold + name commitment)  | ✅ `aztec-nargo execute` (tier_100 over live Plaid data)                                                                          |
| Proof generated + natively verified                                  | ✅ `aztec-bb` — "Proof verified successfully"                                                                                     |
| Public inputs                                                        | ✅ proof **500**, vk **115**, public_inputs **3** = `[owner_id, min_credit_limit, name_commitment]` (tier_100 → `[1, 100, …]`)    |
| `vk_hash` per tier — `aes_gcm/zktls_credit_attestation` (the AUTHORIZED tier leaves) | tier_100 `0x098325d6…3816`, tier_1000 `0x1a4be207…13ef`, tier_10000 `0x11f18920…7c68` — tier root `0x2283ef97…f171`            |
| **Backend-tunnelled capture** (`app/server/backend.ts`)             | ✅ `POST /api/plaid/capture`: backend (holds creds) makes the authenticated `sandbox.plaid.com/identity/get` POST TUNNELLED through the SEPARATE key-blind relay, merges the relay's signed commitment into the witness, returns `{witness, display}` (NO creds). |
| Live TLS source (`basic/tls-attestor/`)                             | ✅ real POST to `sandbox.plaid.com/identity/get`; attests personal credit-card `balances.limit` + owner name (targets `tier_100`) |
| In-browser proving path (live, TLS 1.2 / AES-GCM)                   | ✅ end-to-end: the backend (`app/server/backend.ts POST /api/plaid/capture`, in-process Node TLS1.2 capturer `capture_tls12.ts` tunnelled through the key-blind relay) returns `{witness, display}`; the app (`app/src/data/captureWitness.ts`) proves it in-browser via `proveCiphertext.ts`. |
| Contract interface                                                   | ✅ `reputation.verify_attestation` takes `[Field;3]` and authorizes tiers by `vk_hash` via a Merkle root (tier stays hidden)      |
| In-Aztec recursive verify (sandbox tx)                               | ⛔ deferred (planned)                                                                                                             |

## Why a port (not the upstream demo)

The upstream demo pins `4.2.0-aztecnr-rc.2`, whose `aztec-nr` does **not** compile under
nargo beta.21 — failures are inside the library itself (`MockNote: Packable`, `u1` removed,
`EmbeddedCurvePoint.is_infinite`, poseidon `RATE`). A 4.3.0 contract can only depend on libs
that compile under the same toolchain, so the verifier had to be ported. `plaid_credit_check`
uses the **hash path**. The **commitment path** (Pedersen on Grumpkin) is also ported to
`primus_att_verifier_lib` for beta.21 (`verify_attestation_comm` / `verify_commitment_group`),
faithful to upstream: single Grumpkin G + a caller-supplied generator H, content pre-chunked
into Fields, ECDSA over `hash`, batched-MSM group check. It hides low-entropy fields via
blinding where the hash path's `sha256(value)` is brute-forceable.

## How it fits together

1. An independent attestor (Primus, or any trusted attestor) signs a HASH attestation over
   two fields — the credit-card limit and the account-holder name (`sha256` of each),
   sourced via the live `tls-attestor/`.
2. `plaid_credit_check` (inner circuit) takes the attestation + the private limit + the
   private name, and constrains: attestor ECDSA signature (against the **pinned** attestor
   key) + request URL allow-list + `sha256(contents[i])==data_hash[i]` for both fields +
   `credit_limit >= MIN_CREDIT_LIMIT`, and computes `name_commitment = Poseidon2(name)`.
   Public inputs: `[owner_id, min_credit_limit, name_commitment]` (the last is a public RETURN).
3. The borrower proves it with bb → an UltraHonk proof (`-t noir-recursive`).
4. `reputation.verify_attestation(owner_id, source_id, vk, proof, public_inputs, key_hash)`
   recursively verifies it; the contract binds `public_inputs[0]==owner_id` and trusts the
   VK hash (the authorized source). The limit and name never reach the chain — only the name
   commitment, for a future zkPassport equality check. The contract authorizes the tier by its
   `vk_hash` (via a committed Merkle root), so which tier the holder used stays hidden.

The policy (attestor key + allowed URL + threshold) is **hardcoded in the circuit**, so the
VK commits to it; authorizing the `vk_hash` means exactly "credit limit ≥ MIN_CREDIT_LIMIT,
attested by THIS key, for THIS URL, for the holder committed in `public_inputs[2]`". The
attestor key is a PLACEHOLDER (secp256k1 generator G) — set it to the real registered attestor
key before production.

## Reproduce

`basic/tls-attestor/` does a real TLS POST to Plaid and writes a `Prover.toml`, signing with a test
attestor key = scalar `1` (pubkey = generator G, matching the circuit's pinned placeholder).
For a real attestor, obtain a genuine signature and pin that key. (Needs Plaid sandbox creds in
`basic/tls-attestor/.env`; see `.env.example`.)

`tls_attestor.ts` targets the `tier_100` circuit (≥100); point it at another tier by editing
`MIN_CREDIT_LIMIT` + `TIER_DIR` at its top. The workspace's build artifacts live at
`basic/plaid_credit_check/target/` (one JSON per tier).

```sh
cd basic/tls-attestor && npm install && node tls_attestor.ts  # real TLS POST -> Prover.toml (tier_100)
cp Prover.toml ../plaid_credit_check/tier_100/Prover.toml
cd ../plaid_credit_check
aztec-nargo compile                                           # builds all tier circuits
(cd tier_100 && aztec-nargo execute witness)                 # solves => writes ../target/witness.gz
aztec-bb write_vk -t noir-recursive -b target/plaid_credit_check_100.json -o ./target
aztec-bb prove   -t noir-recursive -b target/plaid_credit_check_100.json \
                 -w target/witness.gz -k target/vk -o ./out --output_format json
aztec-bb verify  -t noir-recursive -p out/proof -k target/vk -i out/public_inputs
```

Result: proof.json = 500 fields, vk.json = 115 fields, public_inputs = `[1, 100, name_commitment]`;
native verify says "Proof verified successfully".

## Backend-tunnelled capture (the live app path)

The privacy-delivering capture path where **the BACKEND holds the Plaid creds** (the borrower never
does) yet **no party except the backend sees the financial plaintext** — and the proof reveals only
`[owner_id, min_credit_limit, name_commitment]` on-chain. The backend makes its authenticated
`POST sandbox.plaid.com/identity/get` **tunnelled through the independent key-blind relay**; the
relay signs the per-record ciphertext commitments + SNI; the backend merges that signature into a
`ciphertext_attestation` witness; the browser proves it.

Real Plaid serves TLS 1.2 + ECDHE-RSA-AES128-GCM-SHA256, so the capture is now **pure Node,
in-process** (`app/server/capture_tls12.ts`) — Node's `tls.connect` negotiates Plaid's only suite
natively (the capturer ASSERTS `socket.getCipher().name === 'ECDHE-RSA-AES128-GCM-SHA256'`), the TLS
1.2 `keylog` event yields the master secret, and a passthrough Duplex bridged to the relay WebSocket
tees the raw records. The witness targets the TLS1.2-AES-GCM circuit
(`aes_gcm/zktls_credit_attestation/`).

```
app/server/backend.ts  (holds PLAID_CLIENT_ID/SECRET/ACCESS_TOKEN — server-side ONLY, never to the browser)
   POST /api/plaid/capture
     -> capture_tls12.ts  (in-process)
          --WS-->  blind relay (RELAY_RECORD_FORMAT=tls12-gcm)  --TCP-->  sandbox.plaid.com:443   (SEPARATE process!)
                       (key-blind: sees only AES-GCM ciphertext; signs {host, record_commitments[], time})
     -> derive server_write_key/IV (TLS1.2 PRF) -> find the response app-data record -> GCM-decrypt SELF-CHECK
     -> assemble the AES-GCM witness (hs.master_secret[48]+randoms; rec.explicit_nonce[8]/aad[13]/tag[16]) ;
        MERGE the relay's signed commitment frame into witness.att
     -> returns { witness, display }   (display = decrypted name + limit + relay-attested host/pubkey; NO creds)
browser  proveCiphertextAttestation(witness, tier)   ->  on-chain new_attestation
```

**TRUST SEPARATION (load-bearing):** the relay MUST run as a **separate process / a separate trust
domain**. The integrity guarantee only holds if the backend does NOT hold the relay's signing key —
the relay forwards ciphertext key-blind and signs `{host, record_commitments, time}` independently.
The backend holds the Plaid creds + sees the plaintext it fetched (it made the call), but the proof
keeps the plaintext off-chain and out of the browser.

**Run (local):**
```
# 1. the SEPARATE key-blind relay (its own trust domain; owns the signing key)
cd zktls-poc/blind-relay && RELAY_RECORD_FORMAT=tls12-gcm RELAY_DEFAULT_TARGET=sandbox.plaid.com:443 node --experimental-strip-types src/relay.ts
# 2. the backend (reads creds from app/server/.env; in-process Node capturer dials the relay over WS)
cd app/server && RELAY_TARGET=sandbox.plaid.com:443 node backend.ts
# 3. POST /api/plaid/capture -> { witness, display }, then prove in-browser
```

The circuit pins `sandbox.plaid.com`; the relay reads the SNI off the cleartext ClientHello. The
backend negotiates Plaid's only suite (`ECDHE-RSA-AES128-GCM-SHA256`, asserted), runs a GCM-decrypt
self-check, and emits the witness in the AES-GCM circuit shape (`rec.seq`, `rec.ct_len`, `aad[13]`,
`explicit_nonce[8]`, `tag[16]`, `master_secret[48]`) merged with the relay's signed commitment. The
`display` payload carries only the decrypted name + limit + relay-attested host/pubkey — no
client_id/secret/access_token.

## Authorized tier leaves

The `reputation` contract authorizes tiers by committing to a Merkle root of leaves
`poseidon2([source_id, vk_hash, score])` (built by `tier-tree/build.ts`, depth 8 = 256 slots). The
root commits ONLY to the three `aes_gcm/zktls_credit_attestation` tier leaves (indices 0..2), so the
contract accepts ONLY the in-ZK AES-128-GCM decryption circuit. vk_hashes derived via
`aztec-bb write_vk -t noir-recursive` (through `tier-tree/build.ts`):

| tier       | aes_gcm/zktls_credit_attestation vk_hash                             |
| ---------- | -------------------------------------------------------------------- |
| tier_100   | `0x098325d6f3e687e53b2b762176de415539059bf4de29fb50f380b1378f493816` |
| tier_1000  | `0x1a4be207de107d8b9e6ba81ca717d4e08c9ca83e0973a4b0bcfe92d7703b13ef` |
| tier_10000 | `0x11f1892090a7982997762c5149b202eac568165be8f71d5e6665eb9eb5b67c68` |

Tier root: `0x2283ef97898f3b2f222a369de572230964b703370ad18c4dba146c386f89f171`
(in `app/src/aztec/tierTree.json`). The cheaper `basic/plaid_credit_check` circuits remain compiled
but are not authorized; to also accept them, add their entries to `TIERS` in `tier-tree/build.ts` at
the next free leaf indices, re-run `node tier-tree/build.ts`, and re-schedule the root via
`reputation.set_tier_root`.

## On-chain cost (authoritative)

Measure the **contract** with `aztec profile gates` (counts the ClientIVC-folded cost), NOT
`aztec-bb gates` on a standalone bin (which builds a flat one-shot recursive verifier):

- `reputation.verify_attestation` (recursive verify) = **46,426 gates** — measured with the earlier
  `[Field;2]` interface; the contract now uses `[Field;3]` but hasn't been re-profiled
  (recursive-verify cost is largely independent of the public-input count, so expect a similar figure).

So the on-chain verify is cheap (~46k) — the contract just folds the borrower's proof. The
borrower pays the larger off-chain cost (~84k to prove `plaid_credit_check`). Both well under
~300k.

## Gotchas (recorded for the next person)

- bb scheme/preset flag is **`-t/--verifier_target noir-recursive`** (poseidon2+ZK), NOT `--preset`.
- `--output_format` is `binary|json`; **`json` is the fields form**. `write_vk` must run **before** `prove`.
- noble `@noble/curves` **v2**: `.js`-suffixed imports; `sign()` returns a 64-byte `r||s`. Two
  defaults break bb's ECDSA and must be overridden: **`lowS: true`** and **`prehash: false`**.
- An all-zero placeholder pubkey **crashes `aztec-bb gates`** (`(0,0)` off-curve) — use a valid point (G).
- `aztec-nargo execute` of a recursive-verify circuit is **not** a soundness check, and standalone
  `aztec-bb verify` of a `noir-recursive` proof does not apply — the Aztec kernel is the consumer.
  A sound recursive-verify demo needs the sandbox (deferred).

## Flagged assumptions / known gaps (NOT addressed)

- **Attestor trust + key pinning.** Soundness rests on the pinned attestor key being an
  independent attestor's (not the borrower's). Placeholder = G; pin a real registered key.
  If the key rotates, a hardcoded pin breaks → use an on-chain registry mirror.
- **Partial identity binding:** `name_commitment` (Poseidon2 of the attested holder name) is now
  exposed as `public_inputs[2]` for a FUTURE zkPassport match — but (a) it is not yet checked
  against any zkPassport proof, and (b) nothing ties the attested name or `owner_id` to the actual
  caller. The name-commitment scheme (Poseidon2 over the UTF-8 bytes padded to `MAX_CONTENT_LEN`)
  must be reproduced identically on the zkPassport side for the future equality check to match.
- **Data-source ToS:** proxy-TLS querying a third party may breach its terms; use a mock/demo endpoint.

## Next step (deferred)

The mechanism is now implemented: `reputation.verify_attestation` takes `[Field;3]` and authorizes
tiers via a `tier_root` Merkle root (admin-scheduled with `set_tier_root`), and the app submits
`new_attestation` with the generated proof via aztec.js. What remains deferred is confirming the
sound, end-to-end recursive verify on a live sandbox: that the tx succeeds for a valid proof and
fails for a tampered one (so far the wiring + tier-membership have been checked, not a full proving run).
