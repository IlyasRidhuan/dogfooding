// Reusable zkTLS attestation core — shared by the attestor server (server.ts) and the CLI
// (tls_attestor.ts).
//
// Given a Plaid access_token (+ the client_id/secret needed for the call), it does a REAL
// TLS POST to Plaid /identity, selects the personal credit account, picks the highest tier
// the limit clears, signs the attestation with the sk=1 dev key, and returns the circuit
// witness + display metadata. The secret / access_token are used only for the call and are
// NEVER returned.
//
// TRADEOFF: sk=1 (pubkey = the generator G the circuit pins) -> NO attestor independence.
// Real trust needs Primus / MPC-TLS. This simulates the in-path proxy attestor.

import { secp256k1 } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import https from 'node:https';

const PLAID_BASE = 'https://sandbox.plaid.com';
const TLS_URL = `${PLAID_BASE}/identity/get`; // host must match the circuit's pinned ALLOWED_URL
// Must match the circuit globals in ../plaid_credit_check/lib/src/lib.nr
const MAX_URL_LEN = 128;
const MAX_CONTENT_LEN = 64;
// Tier thresholds — must match the plaid_credit_check tier circuits (tier_100/1000/10000).
const TIERS = [100, 1000, 10000];

export interface AttestInput {
  accessToken: string;
  clientId: string;
  secret: string;
}

/** Circuit witness (numbers) + display metadata. No secret/access_token included. */
export interface TierWitness {
  tier: number; // chosen threshold; selects which tier circuit the prover uses
  limit: number; // extracted credit limit (display)
  ownerName: string; // display (PII) — committed in-circuit, not a public input
  account: { id: string; name: string };
  url: string; // the data-source URL the attestor queried over TLS
  cert: { cn?: string; issuer?: string; validTo?: string };
  // --- plaid_credit_check inputs ---
  owner_id: string;
  min_credit_limit: string;
  hash: number[]; // 32
  signature: number[]; // 64
  data_hashes: number[][]; // [[32], [32]]
  contents: { len: number; storage: number[] }[]; // [{len, [64]}, {len, [64]}]
  request_urls: { len: number; storage: number[] }[]; // [{len, [128]}, {len, [128]}]
}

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
interface FetchResult {
  status?: number;
  body: string;
  cert: { subject?: { CN?: string }; issuer?: { O?: string }; valid_to?: string };
}

function fetchTls(
  url: string,
  method: string,
  headers: Record<string, string | number>,
  body?: string,
): Promise<FetchResult> {
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method, headers }, (res) => {
      const cert = (res.socket as { getPeerCertificate?: () => FetchResult['cert'] }).getPeerCertificate?.();
      let data = '';
      res.on('data', (d) => (data += d));
      res.on('end', () => resolve({ status: res.statusCode, body: data, cert: cert ?? {} }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

const pad = (a: Uint8Array, n: number): number[] => {
  const o = new Array<number>(n).fill(0);
  Array.from(a).forEach((b, i) => (o[i] = b));
  return o;
};

function pickTier(limit: number): number {
  let chosen = 0;
  for (const t of TIERS) if (limit >= t) chosen = t;
  if (chosen === 0) throw new Error(`credit limit ${limit} is below the lowest tier (${TIERS[0]})`);
  return chosen;
}

export async function attest({ accessToken, clientId, secret }: AttestInput): Promise<TierWitness> {
  // 1) Real TLS session to Plaid (the connection the attestation is built from).
  const body = JSON.stringify({ client_id: clientId, secret, access_token: accessToken });
  const res = await fetchTls(
    TLS_URL,
    'POST',
    {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body),
      'User-Agent': 'zktls-attestor',
    },
    body,
  );
  if (res.status !== 200) throw new Error(`Plaid /identity HTTP ${res.status}: ${res.body.slice(0, 200)}`);

  // 2) Select the personal credit account; extract balances.limit + holder name.
  const json = JSON.parse(res.body) as PlaidResponse;
  const accounts: Account[] = Array.isArray(json.accounts) ? json.accounts : [];
  const credit = accounts.filter((a) => a.type === 'credit' && a.holder_category !== 'business');
  if (credit.length === 0) throw new Error('no personal account with type "credit" found');
  const acct = credit[0];
  const ownerNames: string[] = (acct.owners ?? []).flatMap((o) => o.names ?? []);
  const value = String(acct.balances?.limit);
  const name = ownerNames[0];
  if (!name) throw new Error('no owner name found on the credit account');
  if (!/^[0-9]+$/.test(value)) throw new Error(`balances.limit is not a decimal integer: ${value}`);
  const nameBytes = new TextEncoder().encode(name);
  if (value.length > MAX_CONTENT_LEN) throw new Error(`limit exceeds MAX_CONTENT_LEN (${MAX_CONTENT_LEN})`);
  if (nameBytes.length > MAX_CONTENT_LEN) throw new Error(`name exceeds MAX_CONTENT_LEN (${MAX_CONTENT_LEN})`);
  const urlBytes = new TextEncoder().encode(TLS_URL);
  if (urlBytes.length > MAX_URL_LEN) throw new Error(`URL exceeds MAX_URL_LEN (${MAX_URL_LEN})`);

  const limit = Number(value);
  const tier = pickTier(limit);

  // 3) Attestor signs (sk=1 -> pubkey = G). Two attested fields: [credit limit, holder name].
  const sk = new Uint8Array(32);
  sk[31] = 1;
  const contentsBytes: Uint8Array[] = [new TextEncoder().encode(value), nameBytes];
  const dataHashes: Uint8Array[] = contentsBytes.map((c) => sha256(c));
  // Sign a digest that COMMITS TO THE DATA: sha256(data_hashes[0] || data_hashes[1] || ...).
  // The circuit recomputes this and asserts it equals the signed hash, so the signature binds
  // the attested limit + name (closing the gap where it only covered url|selector).
  const preimage = new Uint8Array(dataHashes.length * 32);
  dataHashes.forEach((h, i) => preimage.set(h, i * 32));
  const msgHash = sha256(preimage);
  const sig: Uint8Array = secp256k1.sign(msgHash, sk, { lowS: true, prehash: false });

  return {
    tier,
    limit,
    ownerName: name,
    account: { id: acct.account_id, name: acct.name },
    url: TLS_URL,
    cert: { cn: res.cert?.subject?.CN, issuer: res.cert?.issuer?.O, validTo: res.cert?.valid_to },
    owner_id: '1',
    min_credit_limit: String(tier),
    hash: Array.from(msgHash),
    signature: Array.from(sig),
    data_hashes: dataHashes.map((h) => Array.from(h)),
    contents: contentsBytes.map((c) => ({ len: c.length, storage: pad(c, MAX_CONTENT_LEN) })),
    request_urls: [0, 1].map(() => ({ len: urlBytes.length, storage: pad(urlBytes, MAX_URL_LEN) })),
  };
}
