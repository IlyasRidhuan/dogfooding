# zkTLS AES-128-GCM circuit — gate optimisation findings

TLS 1.2 / AES-128-GCM in-ZK bank-credit-attestation circuit
(`aes_gcm/zktls_credit_attestation/bin_tier_100`). All numbers are **measured** with the local
v5 toolchain unless explicitly marked "estimate":

- nargo `1.0.0-beta.22`
- bb `ef7a751a96`, scheme `ultra_honk`
- gate count = bb `circuit_size` (the value that decides the CRS subgroup)

> Prototypes were built/measured on **copies** in `aes_gcm/scratch_opt/` (component micro-benches)
> and `aes_gcm/full_proto/` (a full-circuit copy). The production circuit sources and the app's
> `app/src/circuits/zktls_credit_attestation_*.json` were **not modified**. Nothing committed.

---

## 1. Baseline

`bb gates -b target/zktls_credit_attestation_100.json`:

| metric | value |
|---|---|
| circuit_size (gates) | **1,032,323** |
| acir_opcodes | 348,781 |
| CRS subgroup | 2^20 = 1,048,576 (96.4% full) |

The three tier binaries (`_100/_1000/_10000`) are byte-identical in structure; they differ only by
the `MIN` generic threshold baked into a single `assert(min_credit_limit == MIN)` and one
`limit >= MIN` comparison. **No 3× duplication of work** — they share the whole `lib` and the only
per-tier delta is a constant. (Artifact sizes differ by < 100 bytes.) So all analysis on tier_100
applies to all three.

### Component breakdown (measured in isolation; see `scratch_opt/`)

Each component was compiled as its own bin (empty-circuit baseline = 132 gates) and measured with
`bb gates`. The full-circuit counts below are derived by sizing each micro-bench to the exact
work the real circuit does.

| component | what it does | measured | how measured |
|---|---|---:|---|
| AES-128 CTR decrypt | `expand_key` + **62** counter blocks (W1=48 + window2=14) | **266,947** | `aes_n` (62 blk + expand) |
| AES H + J0 mask | 2 extra `block_encrypt` in `gcm_tag` | ~8,360 (est) | per-block slope ~4.2K |
| GHASH | tag over **160** blocks (1 AAD + 158 ct + 1 len), 8-bit H-table | **263,010** | `ghash_n` (160 blk) |
| record commitment — SHA256(ct) | `sha256_var(ciphertext, ~2519)` over the **full** record | **~181,300** | `sha_n` (2528 B) |
| record commitment — outer SHA | `sha256_var(preimage, 69)` | ~33,900 | `sha_small`/slope |
| key schedule (PRF) | TLS 1.2 P_SHA256 key-block **derive** + server-**Finished** bind (16 HMAC-SHA256) | **152,659** | `ks_n` (full PRF path) |
| attestation binding SHA | `sha256_var(preimage, 328)` (host‖8×commit‖time) | ~49,500 (est) | SHA slope |
| ECDSA secp256k1 verify | relay signature | **42,924** | `ecdsa_n` |
| http + json + glue + range checks | header scan, predicate, Poseidon name commit, MUXes | ~34,000 (residual) | baseline − sum |

Component sum ≈ **998,600** (96.7% of 1,032,323); the ~34K residual is the HTTP header scan,
JSON predicate, Poseidon, the GHASH-block-assembly MUX, and byte range checks.

SHA-256 cost model (measured): `sha_small`(64 B)=33,944, `sha_n`(2528 B)=185,200 →
**≈ 3,880 gates / 64-byte block + ~26K fixed**. SHA-256 is the second-largest family in the
circuit after AES, summing to **~417K across all call sites** (PRF 153K + ct-digest 181K +
outer-commit 34K + attestation 49K).

The two genuinely dominant costs are **AES decrypt (267K)** and **GHASH (263K)** — both
process the (windowed / full) ciphertext — followed by the **full-record SHA256(ct) (181K)**
and the **PRF (153K)**.

---

## 2. Findings table

| # | optimization | saving (gates) | measured? | risk / security impact | effort |
|---|---|---:|---|---|---|
| 1 | Drop redundant `SHA256(ciphertext)` from the record commitment | **−181,600** | ✅ full circuit | **Changes commitment formula** (relay must match). Sound: GCM tag already authenticates full ct. Needs review. | low (1 fn + relay TS) |
| 2 | Trim AES decrypt windows W1 48→43, W2 [84,98)→[86,94) (62→51 blocks) | **−41,700** | ✅ full circuit | Safe IF the real Plaid layout fits the tighter windows; re-derive offsets from a real capture. Soundness contract unchanged (still comptime-fixed windows + in-window assertions). | low (3 globals) |
| 3 | 1-block P_SHA256 for the server Finished (it needs only 12 B) | **−36,300** | ✅ component | **Safe, no security change** — the 2nd HMAC block `A(2)` is dead work. | low |
| 4 | 8-bit vs 4-bit GHASH H-table | 0 (8-bit already optimal at 160 blk) | ✅ (263,010 vs 267,970) | n/a — confirms current choice | n/a |
| 5 | Shrink `MAX_HEADER` (512→~320) to allow W1 < 43 | ~−15K (est) | no | Safe IF real Plaid header < the new bound. Pins W1. | low |
| 6 | Reduce GHASH/record to actual `ct_len` instead of MAX 2528 B | small | no | **None possible** — real response is ~2519 B (158 blk) ≈ the max already. | n/a |
| 7 | Replace sha256 v0.3.0 dep | 0 gates | no | Fixes the cosmetic `bug:` warning only (see §5). Not a gate win. | med |

**Combined safe-ish wins (1+2+3): −259,600 gates → projected ≈ 772,700.**
Measured proto with **1+2** = **809,025**; adding **3** (−36.3K) ⇒ **≈ 772,700**.

---

## 3. Path to < 2^19 (524,288) — NOT reachable incrementally

Even with every win above (≈ 773K), the circuit stays in the 2^20 subgroup. To halve the CRS we
must drop **another ~249K** below 773K. Where the remaining gates live:

- **GHASH 263K** — a sound GCM tag *requires* authenticating the entire ciphertext (158 blocks).
  Any shortcut (authenticating fewer blocks) is a **GCM forgery hole**: a prover could swap the
  un-authenticated bytes. Not reducible without breaking the security model.
- **AES ~226K (after trim)** — the header scan (`MAX_HEADER`=512 B = 32 blocks) plus the limit at
  block ~41 pins window 1 at ≥ ~43 blocks; window 2 is already near-minimal (8 blocks). Floor ≈ 51
  blocks ≈ 220K.
- **PRF ~116K (after win 3)** — both the key-block derive and the Finished bind are load-bearing
  (they bind `master_secret` → traffic key and → the attested transcript). Can't drop either.

So **< 2^19 is not reachable** by parameter tuning. It needs an **architecture change**, e.g.:

1. **Recursion / proof-splitting.** Move the GCM tag verification (GHASH 263K + 2 AES + the
   full-record SHA, ~450K together) into a *separate* proof and verify it recursively in the main
   circuit. Each sub-proof then fits a smaller subgroup; the outer circuit only carries an aggregation
   verifier. This is the standard way to get a ~1M-gate monolith under 2^19 per-proof, at the cost of
   a recursion layer (and a UltraHonk/MegaHonk recursive verifier ~ a few hundred K gates — so the
   *outer* circuit may not itself drop below 2^19 unless the AES/PRF also move out).
2. **Drop in-circuit GCM tag entirely, lean on the relay.** If the relay is trusted to have checked
   the tag (it can't — it's key-blind), GHASH could go. **Not viable** under the current key-blind
   relay trust model.
3. **Hash-family swap for the *commitments* only** (not the GCM tag): the relay-binding hashes
   (attestation 49K + outer commit 34K) could use Poseidon2 instead of SHA-256 *if the relay also
   uses Poseidon2*. That is a relay-side + security re-modelling change worth ~60–80K, but still
   leaves us > 2^19.

**Verdict: under 2^20 with margin (≈ 773K) is easily reachable and is the recommended target.
Under 2^19 requires recursion (proof-splitting of the GCM/AES layer) — a separate, larger project.**

---

## 4. Prototypes attempted + measured

All in `aes_gcm/scratch_opt/` (components) and `aes_gcm/full_proto/` (full circuit copy of
tier_100, dependency paths fixed, workspace trimmed to one bin).

| prototype | location | result |
|---|---|---|
| full circuit, unmodified | `full_proto` (as copied) | **1,032,323** — reproduces baseline exactly ✅ |
| full circuit, win #1 (no ct-digest in commitment) | `full_proto` | **850,723** (−181,600) ✅ |
| full circuit, win #1 + #2 (trim windows) | `full_proto` | **809,025** (−223,298) ✅ all 26 lib tests pass |
| key schedule, win #3 (1-block Finished PRF) | `scratch_opt/ks_opt` | **116,387** vs `ks_n` 152,659 (−36,272) ✅ |
| GHASH 4-bit table @160 blk | `scratch_opt/ghash_n4` | 267,970 vs 8-bit 263,010 — **8-bit wins**, no change ✅ |
| component baselines | `scratch_opt/{aes_n,ghash_n,sha_n,sha_small,ecdsa_n,empty}` | see §1 table ✅ |

The combined `full_proto` (wins 1+2) passed all 26 `zktls_credit_attestation_lib` tests, including
the soundness fixtures (`test_real_offsets_fall_inside_decrypt_windows`,
`test_chunked_body_start_inside_window1`, the GCM tag round-trip/reject, the JSON hint-pattern
rejections) — confirming the trimmed windows still cover the real field offsets and the commitment
change does not break the tag/predicate path.

---

## 5. SHA-256 v0.3.0 dependency & the `bug:` warnings

`lib/Nargo.toml` pulls `sha256 = { tag = "v0.3.0" }`. Compiling emits repeated:

```
bug: Input to Brillig function is in a separate subgraph to output
     ... no path from the output of this Brillig call to ... return values ...
     This is quite likely a soundness vulnerability
```

**Assessment:** these fire on the library's `build_msg_block` / `pad_msg_block` *unconstrained
helper*, where an unconstrained Brillig hint computes a message block that is then **re-constrained**
in ACIR. The bb subgraph heuristic flags the hint's value as "disconnected," but the hashed output
*is* connected to the circuit's return (the commitment / verify_data feed asserts and public
outputs). For this circuit the warning is a **known false-positive of the v0.3.0 lib under v5
nargo**, not an exploitable hole here. It is still worth removing for cleanliness/audit:

- A **newer `sha256` tag** (the lib was re-worked after v0.3.0 to silence exactly this) would clear
  the warnings at ~the same gate cost — recommended low-priority hygiene.
- `std::hash::sha256_var` is **not available** in beta.22 (the stdlib SHA-256 was moved out to the
  external lib — `error: Could not resolve 'sha256_var'`), so "use the stdlib" is not an option on
  this toolchain.
- This is **not a gate optimization** (same cost) — track it as an audit/cleanup item, not a
  performance one.

---

## 6. Recommendations (ordered by gates-saved / effort)

### Safe wins (no security-model change) — do these
1. **#3 — 1-block P_SHA256 for the server Finished.** −36,300, trivial diff, zero security impact
   (the second HMAC block is dead work). Apply to `key_schedule_tls12::assert_session`.
2. **#2 — trim AES windows** (W1 48→43, W2 [84,98)→[86,94)). −41,700. *Re-derive the exact offsets
   from a real Plaid `/identity/get` capture first* and keep one block of slack; the windows must
   stay comptime constants (soundness). Optionally also #5 (shrink `MAX_HEADER`).

### Changes the security model — implement WITH review
3. **#1 — drop `SHA256(ciphertext)` from the record commitment.** Largest single win, **−181,600**.
   Sound argument: `gcm_tag::verify_tag` already runs GHASH over the *entire* ciphertext under the
   PRF-derived key and asserts the tag; the verified `tag` therefore already pins every ciphertext
   byte (a different ciphertext with the same tag/key/nonce is a 2^-128 GCM forgery). Binding
   `SHA256(aad ‖ explicit_nonce ‖ tag)` is then enough to tie the proof to the relay's attested
   record. **Requires the matching relay-side change** in
   `blind-relay/src/commitment.ts::recordCommitmentTls12Gcm` (drop the inner `SHA256(ct)`), and a
   security review confirming the relay commitment no longer needs an independent ciphertext digest.

### Net effect
Applying **1 + 2 + 3 ⇒ ≈ 772,700 gates** (measured-backed): comfortably inside 2^20 with ~26% head-
room, faster proving (smaller witness/constraint count), but **still 2^20 CRS**. Halving to 2^19
needs recursion (proof-split the GCM/AES layer) — recommended as a separate effort, not a tuning pass.

### Do NOT
- Reduce GHASH block coverage or skip tag verification — breaks GCM soundness.
- Make the decrypt windows runtime/prover-chosen — reintroduces dynamic indexing (the ~4.8M-gate
  pathology the code comments warn about) **and** breaks soundness.
