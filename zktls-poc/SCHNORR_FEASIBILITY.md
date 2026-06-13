# Schnorr-Grumpkin-Poseidon2 feasibility — relay attestation in the zkTLS circuit

**Verdict: GO.** `noir-lang/schnorr` is Schnorr over **Grumpkin** with a **Poseidon2** challenge hash,
compiles cleanly under the local **nargo 1.0.0-beta.22** v5 toolchain, and the relay can produce
matching signatures with **zero custom crypto** because the local v5 barretenberg C++ Schnorr (exposed
via `@aztec/bb.js` and `@aztec/foundation`) has already been changed to the *same* scheme (same DST,
same challenge formula). Replacing the ECDSA-secp256k1 + SHA256-of-ciphertext path with
Poseidon2-hash-of-ciphertext + Schnorr-Grumpkin verify cuts the relay-attestation cost from
~224k gates to ~10k gates.

Pin: `schnorr = { git = "https://github.com/noir-lang/schnorr", tag = "v0.4.0" }`
(rev `9995bcc45e24c9eaccabe3bcf59c36f9aedaa00c`), with its transitive
`poseidon = { git = "https://github.com/noir-lang/poseidon", tag = "v0.3.0" }`.

---

## 1. Curve — Grumpkin (the embedded/cycle curve). CONFIRMED

`src/lib.nr` uses `std::embedded_curve_ops::{EmbeddedCurvePoint, EmbeddedCurveScalar, multi_scalar_mul}`
and the on-curve check `point.y^2 == point.x^3 - 17` — that is Grumpkin (`y² = x³ − 17`), the curve
whose base field equals Noir's `Field` (BN254 scalar field). It is NOT secp256k1 and NOT ed25519, so
the scalar muls compile to native embedded-curve gadgets (cheap), not foreign-field emulation.

Representation:
- Public key: `EmbeddedCurvePoint` = `(x: Field, y: Field)` (Grumpkin point). Build with `EmbeddedCurvePoint::new(x, y)`.
- Signature: `(EmbeddedCurveScalar, EmbeddedCurveScalar)` = `(s, e)`, each scalar is a `{lo: Field, hi: Field}` 128-bit limb pair (`EmbeddedCurveScalar::new(lo, hi)`).
- Message: a single `Field` (see §4 — this is the key shape change vs. the byte-array ECDSA path).

## 2. Challenge hash — Poseidon2. CONFIRMED

```
e = Poseidon2::hash([SCHNORR_CHALLENGE_DST, R.x, pubkey.x, pubkey.y, message], 5)
```
where `SCHNORR_CHALLENGE_DST = Poseidon2(pack_le31("schnorr_grumpkin_poseidon2"))`
(`0x024c76938ed06b8ec1d9094b1013d190baa4011372f0604643bda812a63b832e`). This is exactly the cheap-in-ZK
hash we wanted; no Blake2s/Pedersen/SHA256 anywhere in the verify. The hash is not configurable, but it
is the one we want, so that's moot.

## 3. nargo 1.0.0-beta.22 compatibility. CONFIRMED (compiled locally)

`Nargo.toml` declares `compiler_version = ">=1.0.0"`. Compiled a throwaway crate depending on
`schnorr` v0.4.0 + `poseidon` v0.3.0 with the local v5 nargo
(`.../noir/noir-repo/target/release/nargo`, `1.0.0-beta.22+c57152f9`):
`nargo compile`, `nargo info`, and `nargo test` all succeeded. The `main` calling `verify_signature`
is 34 ACIR opcodes pre-optimisation.

## 4. Verify API

```noir
use schnorr::verify_signature;            // returns bool
use schnorr::assert_valid_signature;      // asserts (panics on bad sig)
use std::embedded_curve_ops::{EmbeddedCurvePoint, EmbeddedCurveScalar};

pub fn verify_signature(
    public_key: EmbeddedCurvePoint,                       // Grumpkin pubkey (x, y as Field)
    signature:  (EmbeddedCurveScalar, EmbeddedCurveScalar), // (s, e), each {lo, hi}
    message:    Field,                                    // single field element
) -> bool
```

Circuit-side call (replacing the current `std::ecdsa_secp256k1::verify_signature` in
`aes_gcm/zktls_credit_attestation/lib/src/attestation.nr`):
```noir
let msg = hash_ciphertext_to_field(att);   // Poseidon2 over the binding preimage -> Field
let pk  = EmbeddedCurvePoint::new(RELAY_PUBKEY_X, RELAY_PUBKEY_Y); // now Field, not [u8;32]
let sig = (EmbeddedCurveScalar::new(s_lo, s_hi), EmbeddedCurveScalar::new(e_lo, e_hi));
assert(schnorr::verify_signature(pk, sig, msg), "relay signature invalid");
```

**Note** — the message is ONE `Field`, not a 32-byte array. So the binding currently computed as
`SHA256(host || record_commitments || le64(time)) -> [u8;32]` must become a Poseidon2 hash producing a
`Field` (e.g. pack the preimage into field-element chunks and `Poseidon2::hash`, or — cheaper — keep the
record commitments as Fields and hash host/time/commitments directly). The relay must build the
identical preimage and hash it the same way to a `Field` before signing.

## 5. Relay-side signing — NO custom signer needed; use @aztec/foundation. CONFIRMED, no hash mismatch

The local v5 barretenberg C++ Schnorr (`barretenberg/cpp/src/barretenberg/crypto/schnorr/schnorr.tcc`)
has been changed to the **identical** scheme:
- same DST string `"schnorr_grumpkin_poseidon2"`,
- same challenge `e = Poseidon2(DST, R.x, pubkey.x, pubkey.y, message_field)`,
- `schnorr_construct_signature(message_field, key_pair)` returns `(s, e)` with `s = k − priv·e`,
  matching the lib's verify `R = s·G + e·pk`.

There is therefore **no hash mismatch** between this lib and aztec's signer — they were written to
match each other (the lib's doc-comment and the C++ comment both reference the C++ pinned test vectors,
and the Noir `pinned_vector_small/large` tests mirror the C++ ones).

Concrete signing path for the relay (`zktls-poc/blind-relay`, Node/TS):
- `@aztec/foundation` `crypto/schnorr` `Schnorr` class:
  - `computePublicKey(privateKey: GrumpkinScalar): Promise<Point>`  → the pinned relay pubkey (x, y).
  - `constructSignature(msg: Fr, privateKey: GrumpkinScalar): Promise<SchnorrSignature>` where `msg` is
    the **Grumpkin-base field** message (the Poseidon2-of-preimage `Fr`), returning `(s‖e)` (64 bytes).
  - `verifySignature(msg, pubKey, sig)` for a round-trip self-check.
- Equivalently call `@aztec/bb.js` directly: `api.schnorrConstructSignature({ messageField, privateKey })`
  → `{ s, e }` (each 32 bytes). `messageField` is the 32-byte LE/BE serialisation of the `Fr`.

So the relay swaps `relay-key.ts` (hand-rolled secp256k1 BigInt + `signPrehash(hash32)`) for the
foundation `Schnorr` signer over a single `Fr` message. The relay private key becomes a `GrumpkinScalar`
(not a secp256k1 scalar). The circuit's pinned `RELAY_PUBKEY_X/Y` become two `Field`s (the Grumpkin
pubkey coords) instead of two `[u8;32]`.
**Caveat:** the relay must compute the message `Fr` with the SAME field-packing + Poseidon2 the circuit
uses; keep that derivation in one shared spec to avoid native/in-circuit drift.

## 6. Gate estimate — measured with local bb (ultra_honk circuit_size)

| Component | Gates (measured) |
|---|---|
| Schnorr-Grumpkin-Poseidon2 `verify_signature` alone (message = given Field) | **4,174** |
| Schnorr verify **+** Poseidon2-hash of a 2,528-byte ciphertext (82× 31-byte chunks, byte range-checks, one Poseidon2 sponge) | **10,323** |
| → implied Poseidon2-hash-of-2528-bytes portion | ~6,100 |

Compare to the current relay-attestation path being replaced:
- ECDSA-secp256k1 verify: ~42,924
- SHA256-of-ciphertext: ~181,300
- **Total ≈ 224,224 gates**

New path ≈ **10,323 gates** → roughly a **20×+ reduction** (~214k gates saved) for the relay-binding
step. (Measured on the 2,528-byte `MAX` ciphertext width = `MAX_PT_LEN` in
`aes_gcm/zktls_credit_attestation/lib/src/lib.nr`; `MAX_RECORDS = 8`, `MAX_HOST_LEN = 64`. The real
preimage also includes host + 8 record commitments + time, adding only a few hundred gates of Poseidon2
on top — negligible vs. the ciphertext hash.)

Caveat on the estimate: the dominant variable cost is the Poseidon2 hash of the ciphertext bytes, which
scales ~linearly with ciphertext length. If the design hashes the already-computed per-record
commitments (Fields) instead of re-hashing raw ciphertext bytes here, the hashing cost drops further
(the AES-GCM path already touches the ciphertext). Either way the total stays in the low-five-figures,
far below the 224k baseline.

---

## Migration checklist (for the eventual code change — NOT done here)

1. `attestation.nr`: replace `RELAY_PUBKEY_X/Y: [u8;32]` with two `Field` Grumpkin coords; replace
   `signature: [u8;64]` with `(s, e)` limbs (or keep 64 bytes and parse into two `EmbeddedCurveScalar`).
2. Replace `binding_hash` (`sha256_var -> [u8;32]`) with a Poseidon2 hash to a single `Field`.
3. Replace `std::ecdsa_secp256k1::verify_signature(...)` with `schnorr::verify_signature(pk, sig, msg)`.
4. Add the dep pin from the top of this doc to the `lib` crate's `Nargo.toml`.
5. `blind-relay`: replace `relay-key.ts` secp256k1 signer with `@aztec/foundation` `Schnorr`
   (`constructSignature(msg: Fr, priv: GrumpkinScalar)`); relay key becomes a Grumpkin scalar; build the
   message `Fr` with the identical field-packing + Poseidon2 the circuit uses; update the circuit's
   pinned pubkey to the new Grumpkin coords.
6. Keep the message-derivation (field packing + Poseidon2 layout) in a single shared spec so the
   native signer and the circuit cannot drift.
