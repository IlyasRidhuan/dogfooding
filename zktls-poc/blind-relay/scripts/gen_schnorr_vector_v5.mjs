// Cross-language Schnorr verify-vector generator using the LOCAL v5 barretenberg bb.js.
//
// The npm-installed @aztec/bb.js is 4.3.0 (legacy schnorr challenge), which does NOT match the v5
// circuit's Schnorr-Grumpkin-Poseidon2 scheme. The locally-built v5 bb.js
// (aztec-packages-private/barretenberg/ts) DOES. This script drives it directly to produce a vector
// the v5-compiled circuit verifies. Pure ESM (no TS strip needed).
//
//   node zktls-poc/blind-relay/scripts/gen_schnorr_vector_v5.mjs
//
// Implements the SHARED message spec inline (mirrors msg_spec.nr / msg_spec.ts) using the v5
// poseidon2Hash so there is exactly ONE hash implementation on the signer side.

import { BarretenbergSync } from "/Users/ilyas/Code/dogfooding/aztec-packages-private/barretenberg/ts/dest/node/index.js";

const MAX_HOST_LEN = 64;
const MAX_RECORDS = 8;
const GRUMPKIN_SCALAR_MODULUS =
  0x30644e72e131a029b85045b68181585d97816a916871ca8d3c208c16d87cfd47n;

const be32 = (v) => {
  const b = Buffer.alloc(32);
  let x = ((v % GRUMPKIN_SCALAR_MODULUS) + GRUMPKIN_SCALAR_MODULUS) % GRUMPKIN_SCALAR_MODULUS;
  for (let i = 31; i >= 0; i--) {
    b[i] = Number(x & 0xffn);
    x >>= 8n;
  }
  return b;
};
const toBig = (buf) => BigInt("0x" + Buffer.from(buf).toString("hex"));
const hexF = (b) => "0x" + b.toString(16).padStart(64, "0");
const hex32 = (b) => "0x" + b.toString(16).padStart(32, "0");

let api;
function p2(fields) {
  // fields: array of bigint; pass canonical-BE 32-byte buffers
  const r = api.poseidon2Hash({ inputs: fields.map((f) => be32(f)) });
  return toBig(Buffer.from(r.hash));
}
// poseidon2_bytes: 31-byte LITTLE-ENDIAN chunks -> poseidon2 of chunk fields (matches Noir / foundation)
function poseidon2Bytes(bytes) {
  const fields = [];
  for (let i = 0; i < bytes.length; i += 31) {
    let acc = 0n,
      mul = 1n;
    for (let j = 0; j < 31 && i + j < bytes.length; j++) {
      acc += BigInt(bytes[i + j]) * mul;
      mul *= 256n;
    }
    fields.push(acc);
  }
  if (fields.length === 0) fields.push(0n);
  return p2(fields);
}
const packBe = (bytes) => {
  let acc = 0n;
  for (const b of bytes) acc = acc * 256n + BigInt(b);
  return acc;
};
function recordCommitment(aad, nonce, tag, ct) {
  return p2([packBe(aad), packBe(nonce), packBe(tag), poseidon2Bytes(ct)]);
}
function bindingMessage(host, recs, time) {
  return p2([poseidon2Bytes(host), ...recs, BigInt(time)]);
}

async function main() {
  await BarretenbergSync.initSingleton();
  api = BarretenbergSync.getSingleton();

  const priv = be32(1n); // dev key d=1
  const pkResp = api.schnorrComputePublicKey({ privateKey: priv });
  const pkx = toBig(Buffer.from(pkResp.publicKey.x));
  const pky = toBig(Buffer.from(pkResp.publicKey.y));

  // synthetic attestation (same inputs as the TS/Noir cross-language test)
  const host = Buffer.alloc(MAX_HOST_LEN);
  Buffer.from("sandbox.plaid.com", "utf8").copy(host);
  const aad = Buffer.from([0, 0, 0, 0, 0, 0, 0, 1, 0x17, 0x03, 0x03, 0x00, 0x20]);
  const nonce = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]);
  const tag = Buffer.from(Array.from({ length: 16 }, (_, i) => 0xa0 + i));
  const ct = Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 7 + 3) & 0xff));
  const rc0 = recordCommitment(aad, nonce, tag, ct);
  const recs = new Array(MAX_RECORDS).fill(0n);
  recs[0] = rc0;
  const time = 1700000000;
  const message = bindingMessage(host, recs, time);

  const sig = api.schnorrConstructSignature({ messageField: be32(message), privateKey: priv });
  const sBuf = Buffer.from(sig.s),
    eBuf = Buffer.from(sig.e);
  const v = api.schnorrVerifySignature({
    messageField: be32(message),
    publicKey: { x: pkResp.publicKey.x, y: pkResp.publicKey.y },
    s: sig.s,
    e: sig.e,
  });

  // s, e come back canonical-BE (msgpack field encoding). Split into (lo, hi) 128-bit limbs.
  const sBig = toBig(sBuf),
    eBig = toBig(eBuf);
  const M = (1n << 128n) - 1n;
  const out = {
    pubkey_x: hexF(pkx),
    pubkey_y: hexF(pky),
    message: hexF(message),
    rec_commit0: hexF(rc0),
    sig_s_lo: hex32(sBig & M),
    sig_s_hi: hex32(sBig >> 128n),
    sig_e_lo: hex32(eBig & M),
    sig_e_hi: hex32(eBig >> 128n),
    s_lt_mod: sBig < GRUMPKIN_SCALAR_MODULUS,
    e_lt_mod: eBig < GRUMPKIN_SCALAR_MODULUS,
    time,
    verified: v.verified,
  };
  console.log(JSON.stringify(out, null, 2));
  if (!v.verified) process.exit(2);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
