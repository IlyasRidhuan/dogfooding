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

```
zktls-poc/
  primus_att_verifier_lib/  # ported Primus attestation verifier (Noir lib): HASH path + COMMITMENT path
  plaid_credit_check/       # Nargo workspace: lib/ (generic verify_credit_tier<MIN>) + tier_100/ tier_1000/ tier_10000/ bins (one VK per threshold)
  tls-attestor/             # Path B (INTERIM, removable): self-hosted REAL-TLS fetcher -> Prover.toml
```

## Status

| Piece                                                                | State                                                                                                                             |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `primus_att_verifier_lib` (hash + commitment paths) on 4.3.0         | ✅ compiles                                                                                                                       |
| `plaid_credit_check` tier circuits (workspace; one VK per threshold) | ✅ all 3 compile, **~83,863 gates** each (`aztec-bb gates`)                                                                       |
| Witness solved (ECDSA + URL + sha256 + threshold + name commitment)  | ✅ `aztec-nargo execute` (tier_100 over live Plaid data)                                                                          |
| Proof generated + natively verified                                  | ✅ `aztec-bb` — "Proof verified successfully"                                                                                     |
| Public inputs                                                        | ✅ proof **500**, vk **115**, public_inputs **3** = `[owner_id, min_credit_limit, name_commitment]` (tier_100 → `[1, 100, …]`)    |
| `vk_hash` per tier (the tier leaves)                                 | tier_100 `0x09d5e3cf…0142`, tier_1000 `0x200b314c…9951`, tier_10000 `0x122a1f18…8619`                                             |
| Live TLS source (`tls-attestor/`)                                    | ✅ real POST to `sandbox.plaid.com/identity/get`; attests personal credit-card `balances.limit` + owner name (targets `tier_100`) |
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

`tls-attestor/` does a real TLS POST to Plaid and writes a `Prover.toml`, signing with a test
attestor key = scalar `1` (pubkey = generator G, matching the circuit's pinned placeholder).
For a real attestor, obtain a genuine signature and pin that key. (Needs Plaid sandbox creds in
`tls-attestor/.env`; see `.env.example`.)

`tls_attestor.ts` targets the `tier_100` circuit (≥100); point it at another tier by editing
`MIN_CREDIT_LIMIT` + `TIER_DIR` at its top. The workspace's build artifacts live at
`plaid_credit_check/target/` (one JSON per tier).

```sh
cd tls-attestor && npm install && node tls_attestor.ts        # real TLS POST -> Prover.toml (tier_100)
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
