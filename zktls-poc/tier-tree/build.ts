// Builds the authorized-tier Merkle tree for reputation.set_tier_root and writes the root +
// per-tier membership paths to the app (app/src/aztec/tierTree.json).
//
// Leaves = poseidon2([source_id, vk_hash]) at indices 0..; empty slots are 0. Internal
// nodes = poseidon2([left, right]). This MUST match the reputation contract's leaf composition
// and `merkle_root_from_path` (poseidon2, depth 8). vk_hashes are derived from the compiled tier
// circuits via `aztec-bb write_vk`, so the tree stays in sync with the circuits.
//
// Run: node build.ts   (Node >=23.6)

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Fr } from '@aztec/foundation/curves/bn254';
import { poseidon2Hash } from '@aztec/foundation/crypto/poseidon';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const PLAID_TARGET = join(HERE, '..', 'basic', 'plaid_credit_check', 'target');
// The integrated AES-128-GCM / TLS 1.2 ciphertext-attestation circuit (real Plaid is TLS1.2-AES-GCM,
// not TLS1.3-ChaCha). ~1,031,895 gates; changing the circuit changes the vk_hashes, so we re-derive here.
const CIPHERTEXT_TARGET = join(HERE, '..', 'aes_gcm', 'zktls_credit_attestation', 'target');
const OUT = join(HERE, '..', '..', 'app', 'src', 'aztec', 'tierTree.json');

const SOURCE_ID = 10n; // Plaid credit-check reputation source (family) — public.
const DEPTH = 8;

// v5 (nargo 1.0.0-beta.22 / bb) — `aztec-bb` is NOT v5. Use the locally-built v5 bb so the derived
// vk_hashes match the beta.22-compiled tier circuits + the v5 reputation contract's verify_honk_proof.
// Override with BB=... if your bb lives elsewhere. The `write_vk -t noir-recursive` subcommand/flags
// are unchanged in v5 (it still writes `vk` + `vk_hash` to the output dir). poseidon2 is unchanged
// between @aztec/foundation 4.3.0 and v5 (verified: same hash for the same preimage), so the pinned
// 4.3.0 foundation below still produces a root the v5 contract's poseidon2_hash accepts.
const BB =
  process.env.BB ??
  '/Users/ilyas/Code/dogfooding/aztec-packages-private/barretenberg/cpp/build/bin/bb';

// The authorized tier leaves are the `zktls_credit_attestation` (AES-128-GCM / TLS 1.2) circuit's
// vk_hashes — a drop-in for `plaid_credit_check` (same 3 public inputs, same `noir-recursive`
// flavor) with stronger trust (the attestor only signs a ciphertext commitment, never sees
// plaintext). Derived via `aztec-bb write_vk -t noir-recursive` on
// aes_gcm/zktls_credit_attestation/target/zktls_credit_attestation_{100,1000,10000}.json:
//   tier_100   0x098325d6f3e687e53b2b762176de415539059bf4de29fb50f380b1378f493816
//   tier_1000  0x1a4be207de107d8b9e6ba81ca717d4e08c9ca83e0973a4b0bcfe92d7703b13ef
//   tier_10000 0x11f1892090a7982997762c5149b202eac568165be8f71d5e6665eb9eb5b67c68
//
// The root commits ONLY to these leaves, so the reputation contract accepts ONLY the in-ZK
// AES-128-GCM decryption circuit. The cheaper `plaid_credit_check` circuits remain compiled (and
// `vkHash` can still derive their hashes via PLAID_TARGET) but are not authorized; to also accept
// them, add their entries to TIERS at the next free leaf indices and re-run.
void PLAID_TARGET;
const TIERS = [
  { dir: 'tier_100', threshold: 100, bin: 'zktls_credit_attestation_100', fromCiphertext: true },
  { dir: 'tier_1000', threshold: 1000, bin: 'zktls_credit_attestation_1000', fromCiphertext: true },
  { dir: 'tier_10000', threshold: 10000, bin: 'zktls_credit_attestation_10000', fromCiphertext: true },
];

// Derive each tier's vk_hash from its compiled circuit so the tree matches the circuits. The
// ciphertext-attestation bins live in a different target dir; `fromCiphertext` selects it.
function vkHash(bin: string, fromCiphertext = false): Fr {
  const target = fromCiphertext ? CIPHERTEXT_TARGET : PLAID_TARGET;
  const out = mkdtempSync(join(tmpdir(), 'vk-'));
  execFileSync(
    BB,
    ['write_vk', '-t', 'noir-recursive', '-b', join(target, `${bin}.json`), '-o', out],
    { stdio: 'ignore' },
  );
  return Fr.fromBuffer(readFileSync(join(out, 'vk_hash')));
}

const tiers = TIERS.map((t) => ({
  ...t,
  vk: vkHash(t.bin, (t as { fromCiphertext?: boolean }).fromCiphertext),
}));

// Leaves: poseidon2([source_id, vk_hash]); empty slots are 0.
const leaves: Fr[] = new Array(1 << DEPTH).fill(new Fr(0n));
for (let i = 0; i < tiers.length; i++) {
  leaves[i] = await poseidon2Hash([new Fr(SOURCE_ID), tiers[i].vk]);
}

// Build the tree level by level, keeping every level for sibling paths.
const levels: Fr[][] = [leaves];
for (let L = 0; L < DEPTH; L++) {
  const cur = levels[L];
  const next: Fr[] = [];
  for (let j = 0; j < cur.length; j += 2) next.push(await poseidon2Hash([cur[j], cur[j + 1]]));
  levels.push(next);
}
const root = levels[DEPTH][0];

const siblingPath = (k: number): string[] => {
  const path: string[] = [];
  for (let L = 0; L < DEPTH; L++) path.push(levels[L][(k >> L) ^ 1].toString());
  return path;
};

const out = {
  sourceId: Number(SOURCE_ID),
  depth: DEPTH,
  root: root.toString(),
  tiers: tiers.map((t, i) => ({
    dir: t.dir,
    threshold: t.threshold,
    vkHash: t.vk.toString(),
    leafIndex: i,
    siblingPath: siblingPath(i),
  })),
};
writeFileSync(OUT, `${JSON.stringify(out, null, 2)}\n`);
console.log('wrote', OUT);
console.log('root:', out.root);
for (const t of out.tiers) {
  console.log(`  ${t.dir}: vk ${t.vkHash.slice(0, 12)}… leaf#${t.leafIndex}`);
}
