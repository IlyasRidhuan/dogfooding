// Shared accessor for bb.js (Barretenberg) — the relay's Poseidon2 + Schnorr signing primitives.
// `@aztec/bb.js` is pinned (package.json `file:`) to the local aztec-packages-private/barretenberg/ts
// build, the SAME barretenberg the circuit is compiled with, so the Schnorr challenge + Poseidon2
// match in-circuit. (The npm @aztec/bb.js 4.3.0 uses a legacy Schnorr challenge that would not verify
// in-circuit — that mismatch is why bb.js is a `file:` dependency, not the registry version.)
import { BarretenbergSync } from "@aztec/bb.js";

let apiPromise: Promise<BarretenbergSync> | null = null;

/** The BarretenbergSync singleton (poseidon2Hash + schnorr* are synchronous on it). */
export function bb(): Promise<BarretenbergSync> {
  if (!apiPromise) {
    apiPromise = (async () => {
      await BarretenbergSync.initSingleton();
      return BarretenbergSync.getSingleton();
    })();
  }
  return apiPromise;
}

export const GRUMPKIN_SCALAR_MODULUS =
  0x30644e72e131a029b85045b68181585d97816a916871ca8d3c208c16d87cfd47n;

/** Canonical bigint -> 32-byte big-endian buffer (the msgpack field encoding bb consumes/returns). */
export function be32(v: bigint): Buffer {
  const b = Buffer.alloc(32);
  let x = ((v % GRUMPKIN_SCALAR_MODULUS) + GRUMPKIN_SCALAR_MODULUS) % GRUMPKIN_SCALAR_MODULUS;
  for (let i = 31; i >= 0; i--) {
    b[i] = Number(x & 0xffn);
    x >>= 8n;
  }
  return b;
}

/** 32-byte big-endian buffer -> bigint. */
export function toBig(buf: Buffer | Uint8Array): bigint {
  return BigInt("0x" + Buffer.from(buf).toString("hex"));
}
