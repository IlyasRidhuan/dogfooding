# `zktls_credit_attestation` — in-ZK TLS 1.2 / AES-128-GCM credit-attestation circuit

**Circuit:** `zktls-poc/aes_gcm/zktls_credit_attestation/` (lib + per-tier binaries `bin_tier_100`,
`bin_tier_1000`, `bin_tier_10000`)
**App integration:** `app/src/data/proveCiphertext.ts` proves it in-browser (in-page, threaded).

This is the circuit wired into the app and the reputation contract. It decrypts a real Plaid TLS 1.2
AES-128-GCM response record **in-ZK**, authenticates it, parses the HTTP/JSON, and proves a
credit-limit predicate. Real Plaid serves over **TLS 1.2 with `ECDHE-RSA-AES128-GCM-SHA256`** (it
does not speak TLS 1.3 or ChaCha20-Poly1305), so this — not the parallel `chacha/` circuit — is the
one used in production.

## What the circuit proves

`prove_credit_from_ciphertext::<MIN>` (`lib/src/lib.nr`) runs these steps, in order:

1. **Relay attestation (`attestation.nr`).** The trust anchor is an independent, **key-blind relay**:
   it forwards the TLS byte stream while holding no keys (it sees only ciphertext) and signs a
   binding over `{ host, record_commitments, time }` with a pinned **secp256k1** key. The circuit
   verifies that signature, asserts the relay-attested host **starts with** the pinned Plaid host
   (`sandbox.plaid.com`, a non-vacuous server-identity check because `host` is in the signed
   preimage), and bounds-checks `n_records`. The decrypted record's commitment must be a member of
   `record_commitments[0..n_records]` (`assert_record_member`). No in-circuit X.509.
2. **Key schedule + Finished binding (`key_schedule_tls12.nr`).** TLS 1.2 `PRF = P_SHA256`. From
   `master_secret` + `server_random` + `client_random` it derives the key block
   `client_write_key(16) || server_write_key(16) || client_write_IV(4) || server_write_IV(4)` and
   takes the **server** write key (16) + write IV (4). It recomputes the server Finished
   (`verify_data = PRF(master_secret, "server finished", transcript_hash)[0..12]`) and asserts it
   matches `hs.server_finished`. The same `master_secret` produces both the traffic keys and the
   Finished, so this binding stops a prover from supplying keys that decrypt the genuine ciphertext
   to a forged plaintext.
3. **Record layer (`record_layer_tls12.nr`).** GCM nonce = `implicit_iv(4) || explicit_nonce(8)`
   (no sequence-number XOR — the seq lives in the AAD). The 13-byte AEAD AAD is
   `seq(8) || type(1) || version(2) || plaintext_len(2)`; `assert_aad_consistent` pins
   `AAD.seq == rec.seq` and `AAD.plaintext_len == ct_len`. The per-record commitment is
   `SHA256(aad(13) || explicit_nonce(8) || tag(16) || SHA256(ciphertext[0..ct_len]))`.
4. **GCM tag verify (`gcm_tag.nr`).** `H = AES_K(0^128)`, `S = GHASH(H, AAD || C || lengths)`,
   `T = S XOR AES_K(J0)` with `J0 = nonce || 0x00000001`; asserts `T == rec.tag`. This authenticates
   the **whole** record under the derived key.
5. **AES-CTR decrypt (`aead_gcm.nr`).** Decrypts (counter starts at 2; counter 1 is the tag mask).
   **Partial / two-window** — see below.
6. **HTTP framing (`http.nr`).** Finds the `\r\n\r\n` boundary, asserts `HTTP/1.1 200`, asserts **no
   `Content-Encoding`** (identity / uncompressed — Plaid honors `Accept-Encoding: identity` by
   omitting the header), and unwraps the first **chunked** (`Transfer-Encoding: chunked`) chunk-size
   line so `body_start` lands on the first JSON byte. Header names checked in both canonical and
   lowercased (HTTP/2) form.
7. **JSON predicate (`json.nr`).** Verifies a prover-supplied offset points at `"limit":`,
   bounded-skips whitespace, parses the integer, and asserts `limit >= MIN`. Verifies a `"names":`
   offset, tolerates whitespace before `[` and `"` (pretty-printed JSON), and Poseidon-hashes the
   holder name. Single-account response (keys are unique); multi-account hardening is a TODO.

**Public inputs:** `[owner_id, min_credit_limit, name_commitment]`, with the `noir-recursive`
flavor, so it is a drop-in for `reputation.verify_attestation`. `min_credit_limit` must equal the
`MIN` baked into the VK for that tier.

## Tiers

Three tiers — **100 / 1000 / 10000** — each a distinct circuit binary (`bin_tier_100`,
`bin_tier_1000`, `bin_tier_10000`) with `MIN` pinned in the VK, so each has its own `vk_hash` / tier
leaf. The app derives the tier from the **captured limit**: it proves the **highest** tier the limit
clears (`O3GenerateProofs.tsx`: `Math.max(...thresholds.filter(thr => limit >= thr))`), e.g. a
$2,500 limit proves the $1,000 tier. The chosen tier selects the circuit bin **and** is the
`min_credit_limit` public input.

## Gate count and sizing

- **Gate count: 1,031,895** (`circuit_size` from `aztec-bb gates`). This is **under 2^20**
  (1,048,576), so the browser prover uses the **default CRS** (2^20) — no `initSRSChonk` needed.
- **`MAX_PT_BYTES = 2528`** (= 158 AES blocks), enough for a real single-account `/identity/get`
  response (~2,519 B). `MAX_PT_WORDS = 632`. Relay sizing: `MAX_HOST_LEN = 64`, `MAX_RECORDS = 8`.

## How it gets there (current design)

These are the implemented optimizations, not a journey:

- **T-table AES (`aes128_lib`).** `SubBytes + ShiftRows + MixColumns` are folded into u32 T-table
  lookups (`block_encrypt_with_round_keys` reuses round keys expanded once). The S-box is a constant
  byte table (~8 gates/access on bb, ~366× cheaper than the algebraic GF(2^8) inverse); the T-table
  form is byte-exact vs the FIPS reference and ~42% fewer gates/block than the straightforward
  round.
- **8-bit GHASH H-table (`ghash_lib`).** `ghash()` precomputes a byte H-table (`build_table8`: 16
  byte-positions × 256 entries) and does 16 lookups/block over GF(2^128) represented as four
  big-endian u32 limbs (u32 ops hit bb's lookup tables). The bit-loop `gmul` is kept as the
  reference/oracle.
- **Two-window partial decryption (`aead_gcm.nr`).** AES-CTR decrypt is the dominant cost
  (~3.8K gates/block), and the two fields read sit far apart in a real response. So decryption is
  restricted to two **compile-time-fixed** block windows and skips the gap between them:
  - **Window 1** — blocks **`[0, 48)`** (`W1 = 48`, bytes `[0, 768)`): HTTP headers + chunk-size
    line + `"limit":` and its value.
  - **Window 2** — blocks **`[84, 98)`** (`W2_START = 84`, `W2_END = 98`, bytes `[1344, 1568)`):
    `"names":` key + the holder-name string.
  Every plaintext byte outside the two windows is left **zero**.

### Soundness invariant for partial decryption

The whole record stays authenticated regardless of the windows:

- **Full-width tag + commitment.** GHASH (`gcm_tag.nr`) and the `SHA256`-of-ciphertext commitment
  (`record_layer_tls12.nr`) both cover the **full** `MAX_PT_BYTES` width, so the GCM tag verify
  authenticates the entire record. The two windows only narrow the **confidentiality** decode to the
  regions actually read.
- **Absolute CTR counters.** Each window block `blk` uses its **absolute** GCM counter `2 + blk`
  keyed off the nonce and the block's compile-time index — never a relative or prover-positioned
  index — so a decrypted window block produces exactly the keystream a full decrypt would for that
  block. The windows are compile-time constants (static array indexing; a runtime window would be
  catastrophically expensive on bb and would break soundness).
- **Offsets pinned inside the windows.** `lib.nr` asserts `body_start` and `limit_offset` lie inside
  window 1 (`< W1_BYTES = 768`) and that the whole worst-case name read
  (`name_offset .. name_offset + 106`, where `NAME_READ_SPAN = 8 + 16 + 1 + 16 + 1 + 64`) lies
  inside window 2 (`>= W2_START_BYTES = 1344`, `<= W2_END_BYTES = 1568`). A prover therefore cannot
  point a field hint at the undecrypted (zeroed) gap or tail.

## App / contract integration

`proveCiphertext.ts` bundles the three tier circuits, executes the witness (from the backend
capturer `app/server/capture_tls12.ts` via `fetchCapturedWitness`, already in ABI shape), proves
with `UltraHonkBackend` (`verifierTarget: 'noir-recursive'`), and verifies in-page. The three public
inputs are unchanged from the prior circuit, so the `reputation.verify_attestation` contract
interface is unaffected; integrating a tier means adding its `vk_hash` to the tier Merkle root.
