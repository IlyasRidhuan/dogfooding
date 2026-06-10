// CLI: standalone attestation over a real TLS session, using the hardcoded sandbox
// access_token from .env (the dev path; the app path uses Plaid Link via the backend +
// server.ts instead). Shares the attestation core in attest.ts.
//
// Picks the highest tier the credit limit clears and writes that tier's Prover.toml.
//
// Run: node tls_attestor.ts   (Node >=23.6, native type stripping)

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { attest } from './attest.ts';

try {
  process.loadEnvFile(fileURLToPath(new URL('./.env', import.meta.url)));
} catch {
  /* no .env present */
}

const accessToken = process.env.PLAID_ACCESS_TOKEN ?? '';
const clientId = process.env.PLAID_CLIENT_ID ?? '';
const secret = process.env.PLAID_SECRET ?? '';
if (!accessToken || !clientId || !secret) {
  throw new Error('PLAID_ACCESS_TOKEN / PLAID_CLIENT_ID / PLAID_SECRET must be set in .env');
}

const w = await attest({ accessToken, clientId, secret });
console.log('--- attested over real TLS (attestor = sk1 dev key; NOT independent) ---');
console.log(`  account: ${w.account.name} (${w.account.id})`);
console.log(`  owner:   ${w.ownerName}`); // PII; committed in-circuit, never a public input
console.log(`  limit:   ${w.limit} -> tier_${w.tier}`);
console.log(`  cert:    CN=${w.cert.cn} | issuer=${w.cert.issuer} | valid to ${w.cert.validTo}`);

// --- emit Prover.toml into the matching tier package ---
const arr = (xs: number[]): string => '[' + xs.map((b) => `"${b}"`).join(', ') + ']';
let t = '';
t += `owner_id = "${w.owner_id}"\n`;
t += `min_credit_limit = "${w.min_credit_limit}"\n`;
t += `hash = ${arr(w.hash)}\n`;
t += `signature = ${arr(w.signature)}\n`;
t += `data_hashes = [${w.data_hashes.map(arr).join(', ')}]\n`;
for (const c of w.contents) {
  t += `\n[[contents]]\nlen = "${c.len}"\nstorage = ${arr(c.storage)}\n`;
}
for (const u of w.request_urls) {
  t += `\n[[request_urls]]\nlen = "${u.len}"\nstorage = ${arr(u.storage)}\n`;
}

const tierDir = `tier_${w.tier}`;
const dest = fileURLToPath(new URL(`../plaid_credit_check/${tierDir}/Prover.toml`, import.meta.url));
writeFileSync(dest, t);
console.log(`--- wrote ../plaid_credit_check/${tierDir}/Prover.toml ---`);
console.log(`  (cd ../plaid_credit_check/${tierDir} && aztec-nargo execute witness)`);
