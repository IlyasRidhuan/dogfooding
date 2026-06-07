// Path B (INTERIM) — self-hosted TLS-fetching attestor.
//
// Does a REAL HTTPS/TLS request (GET or POST), selects the personal credit account from a
// Plaid /identity (accounts[]) response, extracts balances.limit (the attested number) plus
// the holder name, and emits Prover.toml for ../plaid_credit_check, so the credit-limit proof
// is over data from a genuine TLS session (not a fabricated payload).
//
// Config + secrets come from .env (gitignored; see .env.example). Secrets are injected
// into the request headers/body and are NEVER logged or committed.
//
// Runs directly on Node >=23.6 (native type stripping, no build step): node tls_attestor.ts
//
// TRADEOFF: the attestor is YOU — it signs with sk=1 (pubkey = the generator G the
// circuit pins), so it's drop-in/removable but provides NO independence. Real trust
// needs Path A (Primus) or Path C (MPC-TLS/TLSNotary). See README.

import { secp256k1 } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import https from 'node:https';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// --- minimal shapes for the Plaid /identity response we consume ---
interface Balances {
  limit: number | null;
}
interface Owner {
  names?: string[];
}
interface Account {
  account_id: string;
  name: string;
  type: string;
  holder_category?: string;
  balances?: Balances;
  owners?: Owner[];
}
interface PlaidResponse {
  accounts?: Account[];
}
interface FetchOpts {
  method: string;
  headers: Record<string, string | number>;
  body?: string;
}
interface FetchResult {
  status?: number;
  body: string;
  cert: { subject?: { CN?: string }; issuer?: { O?: string }; valid_to?: string };
}

// --- load .env (Node built-in; no dependency) ---
try {
  process.loadEnvFile(fileURLToPath(new URL('./.env', import.meta.url)));
} catch {
  /* no .env present — fall back to process env / defaults */
}

const TLS_URL: string = process.env.TLS_URL || 'https://api.github.com/repos/AztecProtocol/aztec-packages';
const ALLOWED_URL: string = process.env.ALLOWED_URL || 'https://api.github.com'; // must match circuit pin
// What this attestation is over; bound into the signed message (the circuit doesn't parse it).
const SELECTOR = 'plaid:credit.balances.limit+owners.names';
const METHOD: string = (process.env.HTTP_METHOD || 'GET').toUpperCase();

// Must match the circuit globals in ../plaid_credit_check/lib/src/lib.nr
const MAX_URL_LEN = 128;
const MAX_CONTENT_LEN = 64; // fits both the limit (ASCII decimal) and the holder name
// Targets the tier_100 circuit: must equal that tier's pinned MIN_CREDIT_LIMIT (the
// `verify_credit_tier::<100>` in ../plaid_credit_check/tier_100). Point at a different tier
// (tier_1000 / tier_10000) by changing this to match.
const MIN_CREDIT_LIMIT = 100;
const TIER_DIR = 'tier_100';

// --- build request: headers (secrets) + optional POST body (${VAR} substituted) ---
const interpolate = (s: string): string => s.replace(/\$\{([A-Z0-9_]+)\}/g, (_, k) => process.env[k] ?? '');
const headers: Record<string, string | number> = { 'User-Agent': 'zktls-path-b-attestor' };
if (process.env.ATTESTOR_BEARER_TOKEN) {
  headers['Authorization'] = `Bearer ${process.env.ATTESTOR_BEARER_TOKEN}`;
}
if (process.env.ATTESTOR_API_KEY) {
  headers[process.env.ATTESTOR_API_KEY_HEADER || 'x-api-key'] = process.env.ATTESTOR_API_KEY;
}
if (process.env.EXTRA_HEADERS) {
  Object.assign(headers, JSON.parse(process.env.EXTRA_HEADERS));
}
let body: string | undefined;
if (METHOD === 'POST') {
  body = interpolate(process.env.POST_BODY || '');
  headers['Content-Type'] = process.env.POST_CONTENT_TYPE || 'application/json';
  headers['Content-Length'] = Buffer.byteLength(body);
}

function fetchTls(url: string, opts: FetchOpts): Promise<FetchResult> {
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method: opts.method, headers: opts.headers }, (res) => {
      const cert = (res.socket as { getPeerCertificate?: () => FetchResult['cert'] }).getPeerCertificate?.();
      let data = '';
      res.on('data', (d) => (data += d));
      res.on('end', () => resolve({ status: res.statusCode, body: data, cert: cert ?? {} }));
    });
    req.on('error', reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

// --- 1. Real TLS session ---
if (!TLS_URL.startsWith(ALLOWED_URL)) {
  throw new Error(`TLS_URL must start with ALLOWED_URL (${ALLOWED_URL}); re-pin the circuit to change host`);
}
const res = await fetchTls(TLS_URL, { method: METHOD, headers, body });
if (res.status !== 200) throw new Error(`HTTP ${res.status}: ${res.body.slice(0, 200)}`);
console.log('--- real TLS session established ---');
console.log('  method:  ', METHOD);
console.log('  url:     ', TLS_URL);
console.log('  server CN:', res.cert?.subject?.CN, '| issuer:', res.cert?.issuer?.O, '| valid to:', res.cert?.valid_to);
// NOTE: request headers/body are intentionally NOT logged (may contain secrets).

// --- 2. Select the personal credit account; extract balances.limit + owner names ---
const json = JSON.parse(res.body) as PlaidResponse;
const accounts: Account[] = Array.isArray(json.accounts) ? json.accounts : [];
// Personal account may omit holder_category, so exclude business rather than require "personal".
const credit = accounts.filter((a) => a.type === 'credit' && a.holder_category !== 'business');
if (credit.length === 0) throw new Error('no personal account with type "credit" found');
if (credit.length > 1) {
  console.warn(`  note: ${credit.length} personal credit accounts; using the first ("${credit[0].name}")`);
}
const acct = credit[0];
const ownerNames: string[] = (acct.owners ?? []).flatMap((o) => o.names ?? []);
const value = String(acct.balances?.limit);
const name = ownerNames[0];
console.log(`  account:   ${acct.name} (${acct.account_id})`);
console.log(`  owner:     ${name}`); // PII; attested + committed (Poseidon2), but the raw name never leaves the circuit
console.log(`  limit:     ${value}`);
if (!name) throw new Error('no owner name found on the credit account');
if (!/^[0-9]+$/.test(value)) throw new Error(`balances.limit is not a decimal integer: ${value}`);
const nameBytes = new TextEncoder().encode(name);
if (value.length > MAX_CONTENT_LEN) throw new Error(`limit exceeds MAX_CONTENT_LEN (${MAX_CONTENT_LEN})`);
if (nameBytes.length > MAX_CONTENT_LEN) throw new Error(`name exceeds MAX_CONTENT_LEN (${MAX_CONTENT_LEN})`);
const urlBytes = new TextEncoder().encode(TLS_URL);
if (urlBytes.length > MAX_URL_LEN) throw new Error(`URL exceeds MAX_URL_LEN (${MAX_URL_LEN})`);
if (Number(value) < MIN_CREDIT_LIMIT) {
  console.warn(`  WARNING: limit ${value} < MIN_CREDIT_LIMIT (${MIN_CREDIT_LIMIT}) — the circuit's threshold assert will FAIL.`);
}

// --- 3. Attestor signs (sk=1 -> pubkey = G, the circuit's pinned placeholder) ---
const sk = new Uint8Array(32);
sk[31] = 1;
// Two attested fields, in circuit order: contents[0] = credit limit, contents[1] = holder name.
const contents: Uint8Array[] = [new TextEncoder().encode(value), nameBytes];
const dataHashes: Uint8Array[] = contents.map((c) => sha256(c));
const msgHash = sha256(new TextEncoder().encode(`${TLS_URL}|${SELECTOR}`));
const sig: Uint8Array = secp256k1.sign(msgHash, sk, { lowS: true, prehash: false });

// --- 4. Emit Prover.toml ---
const pad = (a: Uint8Array, n: number): number[] => {
  const o = new Array<number>(n).fill(0);
  Array.from(a).forEach((b, i) => (o[i] = b));
  return o;
};
const arr = (xs: Iterable<number>): string => '[' + Array.from(xs).map((b) => `"${b}"`).join(', ') + ']';
let t = '';
t += `owner_id = "1"\n`;
t += `min_credit_limit = "${MIN_CREDIT_LIMIT}"\n`;
t += `hash = ${arr(msgHash)}\n`;
t += `signature = ${arr(sig)}\n`;
t += `data_hashes = [${dataHashes.map((h) => arr(h)).join(', ')}]\n`;
// contents in circuit order: [credit_limit, name]. name_commitment is a public RETURN of
// the circuit (not supplied here), so the prover cannot forge it.
for (const c of contents) {
  t += `\n[[contents]]\nlen = "${c.length}"\nstorage = ${arr(pad(c, MAX_CONTENT_LEN))}\n`;
}
for (let i = 0; i < 2; i++) {
  t += `\n[[request_urls]]\nlen = "${urlBytes.length}"\nstorage = ${arr(pad(urlBytes, MAX_URL_LEN))}\n`;
}
writeFileSync(new URL('./Prover.toml', import.meta.url), t);
console.log('--- wrote Prover.toml (attestor = sk1 dev key; NOT independent) ---');
console.log(
  `  cp Prover.toml ../plaid_credit_check/${TIER_DIR}/Prover.toml && (cd ../plaid_credit_check/${TIER_DIR} && aztec-nargo execute witness)`,
);
