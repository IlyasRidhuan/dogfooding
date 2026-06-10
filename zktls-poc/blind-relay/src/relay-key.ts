// The relay (notary) signing key — secp256k1 ECDSA.
//
// PLACEHOLDER DEV KEY. This is the notary key that the `ciphertext_attestation`
// circuit pins (`RELAY_PUBKEY_X` / `RELAY_PUBKEY_Y` in
// ../../chacha/ciphertext_attestation/lib/src/attestation.nr). The curve IS
// load-bearing: the circuit verifies the relay's signature with its existing
// `std::ecdsa_secp256k1` gadget, so the relay MUST sign with secp256k1 and
// produce a raw 64-byte (r‖s), low-s signature over the 32-byte SHA-256 message
// hash (the gadget verifies the hash directly — it does NOT hash again).
//
// The dev private key is d = 1, whose public key is the secp256k1 generator G.
// That is exactly the placeholder the circuit pins, so the relay's signatures
// validate end-to-end against the unmodified circuit during development. It is
// NOT secret and MUST be replaced with a real, protected key (and the circuit's
// pinned coordinates updated to match) before the relay attests anything a
// verifier relies on.
//
// secp256k1 is implemented here with BigInt (no dependency beyond the existing
// `ws`) so the relay stays self-contained; Node's built-in `crypto` cannot
// produce a raw prehash ECDSA signature without re-hashing.

import { createHash } from "node:crypto";

// secp256k1 domain parameters.
const P = 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn;
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const GX = 0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n;
const GY = 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n;

// DEV private key. d = 1 => pubkey = G = the circuit's pinned placeholder key.
const PRIV_D = 1n;

type Point = { x: bigint; y: bigint } | null;

function mod(a: bigint, m: bigint): bigint {
  return ((a % m) + m) % m;
}

function invMod(a: bigint, m: bigint): bigint {
  // Extended Euclid.
  let [old_r, r] = [mod(a, m), m];
  let [old_s, s] = [1n, 0n];
  while (r !== 0n) {
    const q = old_r / r;
    [old_r, r] = [r, old_r - q * r];
    [old_s, s] = [s, old_s - q * s];
  }
  return mod(old_s, m);
}

function pointAdd(a: Point, b: Point): Point {
  if (a === null) return b;
  if (b === null) return a;
  if (a.x === b.x && mod(a.y + b.y, P) === 0n) return null;
  let m: bigint;
  if (a.x === b.x && a.y === b.y) {
    m = mod(3n * a.x * a.x * invMod(2n * a.y, P), P);
  } else {
    m = mod((b.y - a.y) * invMod(b.x - a.x, P), P);
  }
  const x3 = mod(m * m - a.x - b.x, P);
  const y3 = mod(m * (a.x - x3) - a.y, P);
  return { x: x3, y: y3 };
}

function scalarMul(k: bigint, point: Point): Point {
  let result: Point = null;
  let addend = point;
  let kk = k;
  while (kk > 0n) {
    if (kk & 1n) result = pointAdd(result, addend);
    addend = pointAdd(addend, addend);
    kk >>= 1n;
  }
  return result;
}

const G: Point = { x: GX, y: GY };
const PUB = scalarMul(PRIV_D, G)!; // = G for d=1

function bytesToBig(b: Uint8Array): bigint {
  let x = 0n;
  for (const byte of b) x = (x << 8n) | BigInt(byte);
  return x;
}

function bigTo32(x: bigint): Buffer {
  const out = Buffer.alloc(32);
  let v = x;
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

// Deterministic-ish nonce for the dev signer: k = SHA256("relay-k" || hash) mod n.
// (Not RFC 6979, but deterministic and adequate for the dev placeholder key.)
function nonce(hash32: Buffer): bigint {
  const h = createHash("sha256").update("relay-k").update(hash32).digest();
  const k = mod(bytesToBig(h), N);
  return k === 0n ? 1n : k;
}

/** Sign a 32-byte message HASH (the SHA-256 of the relay binding preimage). Returns raw r‖s (64B),
 *  low-s — exactly what `std::ecdsa_secp256k1::verify_signature` consumes. */
export function signPrehash(hash32: Buffer): Buffer {
  const z = mod(bytesToBig(hash32), N);
  const k = nonce(hash32);
  const r = mod(scalarMul(k, G)!.x, N);
  if (r === 0n) throw new Error("r=0; pick another nonce");
  let s = mod(invMod(k, N) * (z + r * PRIV_D), N);
  if (s === 0n) throw new Error("s=0; pick another nonce");
  // low-s normalization (the circuit's gadget expects s <= n/2).
  if (s > N / 2n) s = N - s;
  return Buffer.concat([bigTo32(r), bigTo32(s)]);
}

/** Verify a raw 64-byte (r‖s) secp256k1 signature over a 32-byte message HASH. */
export function verifyPrehash(hash32: Buffer, sig: Buffer): boolean {
  if (sig.length !== 64) return false;
  const r = bytesToBig(sig.subarray(0, 32));
  const s = bytesToBig(sig.subarray(32, 64));
  if (r <= 0n || r >= N || s <= 0n || s >= N) return false;
  const z = mod(bytesToBig(hash32), N);
  const sInv = invMod(s, N);
  const u1 = mod(z * sInv, N);
  const u2 = mod(r * sInv, N);
  const pt = pointAdd(scalarMul(u1, G), scalarMul(u2, PUB));
  if (pt === null) return false;
  return mod(pt.x, N) === r;
}

/** Raw 64-byte (X‖Y) uncompressed public key coordinates — the value the circuit pins. */
export function publicKeyXY(): { x: Buffer; y: Buffer } {
  return { x: bigTo32(PUB.x), y: bigTo32(PUB.y) };
}

/** Raw 64-byte public key (X‖Y), hex. */
export function publicKeyHex(): string {
  return Buffer.concat([bigTo32(PUB.x), bigTo32(PUB.y)]).toString("hex");
}

export const KEY_ALGORITHM = "secp256k1";
