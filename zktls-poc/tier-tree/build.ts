// Builds the authorized-tier Merkle tree for reputation.set_tier_root and writes the root +
// per-tier membership paths to the app (app/src/aztec/tierTree.json).
//
// Leaves = poseidon2([source_id, vk_hash, score]) at indices 0..; empty slots are 0. Internal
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
const PLAID_TARGET = join(HERE, '..', 'plaid_credit_check', 'target');
const OUT = join(HERE, '..', '..', 'app', 'src', 'aztec', 'tierTree.json');

const SOURCE_ID = 10n; // Plaid credit-check reputation source (family) — public.
const DEPTH = 8;

// Per-tier reputation scores (placeholders — tune to taste).
const TIERS = [
  { dir: 'tier_100', threshold: 100, bin: 'plaid_credit_check_100', score: 10n },
  { dir: 'tier_1000', threshold: 1000, bin: 'plaid_credit_check_1000', score: 30n },
  { dir: 'tier_10000', threshold: 10000, bin: 'plaid_credit_check_10000', score: 75n },
];

// Derive each tier's vk_hash from its compiled circuit so the tree matches the circuits.
function vkHash(bin: string): Fr {
  const out = mkdtempSync(join(tmpdir(), 'vk-'));
  execFileSync(
    'aztec-bb',
    ['write_vk', '-t', 'noir-recursive', '-b', join(PLAID_TARGET, `${bin}.json`), '-o', out],
    { stdio: 'ignore' },
  );
  return Fr.fromBuffer(readFileSync(join(out, 'vk_hash')));
}

const tiers = TIERS.map((t) => ({ ...t, vk: vkHash(t.bin) }));

// Leaves: poseidon2([source_id, vk_hash, score]); empty slots are 0.
const leaves: Fr[] = new Array(1 << DEPTH).fill(new Fr(0n));
for (let i = 0; i < tiers.length; i++) {
  leaves[i] = await poseidon2Hash([new Fr(SOURCE_ID), tiers[i].vk, new Fr(tiers[i].score)]);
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
    score: t.score.toString(),
    vkHash: t.vk.toString(),
    leafIndex: i,
    siblingPath: siblingPath(i),
  })),
};
writeFileSync(OUT, `${JSON.stringify(out, null, 2)}\n`);
console.log('wrote', OUT);
console.log('root:', out.root);
for (const t of out.tiers) {
  console.log(`  ${t.dir}: vk ${t.vkHash.slice(0, 12)}… score ${t.score} leaf#${t.leafIndex}`);
}
