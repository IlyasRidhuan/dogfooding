// The relay (notary) signing key — Schnorr over Grumpkin with a Poseidon2 challenge.
//
// PLACEHOLDER DEV KEY. This is the notary key the `zktls_credit_attestation` circuit pins
// (`RELAY_PUBKEY_X` / `RELAY_PUBKEY_Y` in
// ../../aes_gcm/zktls_credit_attestation/lib/src/attestation.nr). The scheme IS load-bearing: the
// circuit verifies the relay's signature with `schnorr::verify_signature` (Schnorr-Grumpkin-Poseidon2),
// so the relay MUST sign with the SAME scheme. We sign via bb.js (bb.ts — pinned to the local
// barretenberg build the circuit is compiled with), which implements exactly this scheme (DST
// "schnorr_grumpkin_poseidon2", challenge e = Poseidon2(DST, R.x, pk.x, pk.y, message)).
// See SCHNORR_FEASIBILITY.md + attestation.nr::test_schnorr_cross_language_vector.
//
// The message signed is a SINGLE Field: msg_spec.bindingMessage(host, record_commitments, time). The
// relay private key is a Grumpkin scalar. The dev key d = 1 yields the Grumpkin generator as its public
// key — the placeholder the circuit pins — so dev signatures validate end-to-end. NOT secret; replace
// with a real protected key (and update the circuit's pinned coordinates + this PRIV) before attesting
// anything a verifier relies on.

import { bb, be32, toBig } from "./bb.ts";

// DEV private key. d = 1 => pubkey = Grumpkin generator G = the circuit's pinned placeholder key.
const PRIV = 1n;

let cachedPub: { x: bigint; y: bigint } | null = null;
async function pubKey(): Promise<{ x: bigint; y: bigint }> {
  if (!cachedPub) {
    const api = await bb();
    const r = api.schnorrComputePublicKey({ privateKey: be32(PRIV) });
    cachedPub = { x: toBig(Buffer.from(r.publicKey.x)), y: toBig(Buffer.from(r.publicKey.y)) };
  }
  return cachedPub;
}

/** Sign the message Field (bigint) with the Schnorr-Grumpkin-Poseidon2 relay key. Returns the signature
 *  as the circuit's (s, e) 128-bit limbs (canonical: value = lo + hi*2^128). */
export async function signMessage(
  message: bigint,
): Promise<{ sLo: bigint; sHi: bigint; eLo: bigint; eHi: bigint }> {
  const api = await bb();
  // v5 bb returns (s, e) as canonical-BE 32-byte buffers (msgpack field encoding).
  const sig = api.schnorrConstructSignature({ messageField: be32(message), privateKey: be32(PRIV) });
  const s = toBig(Buffer.from(sig.s));
  const e = toBig(Buffer.from(sig.e));
  const MASK = (1n << 128n) - 1n;
  return { sLo: s & MASK, sHi: s >> 128n, eLo: e & MASK, eHi: e >> 128n };
}

/** Self-check: verify a signature against the relay pubkey (used in tests / the dev round-trip). */
export async function verifyMessage(
  message: bigint,
  s: { lo: bigint; hi: bigint },
  e: { lo: bigint; hi: bigint },
): Promise<boolean> {
  const api = await bb();
  const pk = await pubKey();
  const r = api.schnorrVerifySignature({
    messageField: be32(message),
    publicKey: { x: be32(pk.x), y: be32(pk.y) },
    s: be32(s.lo + (s.hi << 128n)),
    e: be32(e.lo + (e.hi << 128n)),
  });
  return r.verified;
}

/** The relay's Grumpkin public key coordinates (x, y) as 0x-hex Fields — the values the circuit pins. */
export async function publicKeyXY(): Promise<{ x: string; y: string }> {
  const pk = await pubKey();
  const hexF = (b: bigint) => "0x" + b.toString(16).padStart(64, "0");
  return { x: hexF(pk.x), y: hexF(pk.y) };
}

/** Relay public key as "0x<x>:0x<y>" hex (for logging / the witness display). */
export async function publicKeyHex(): Promise<string> {
  const { x, y } = await publicKeyXY();
  return `${x}:${y}`;
}

export const KEY_ALGORITHM = "schnorr-grumpkin-poseidon2";
