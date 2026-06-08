// Broker — the app's backend (the "caller" side of the Plaid connection).
//
// It is the ONLY holder of the Plaid client_id/secret, and the access_token never leaves it
// (the browser only ever gets a sessionId). It owns the Plaid relationship:
//   POST /api/plaid/link-token  -> create a link_token for the browser to open Plaid Link
//   POST /api/plaid/exchange    -> swap the public_token for an access_token (stored here)
//   POST /api/plaid/attest      -> hand the attestor the access_token just-in-time, return witness
//
// The attestor (separate process) does the real TLS /identity call + signs. This broker never
// proves anything; the browser proves locally over the returned witness.
//
// Run: node broker.ts   (Node >=23.6, native type stripping)

import express from 'express';
import cors from 'cors';
import { fileURLToPath } from 'node:url';

try {
  process.loadEnvFile(fileURLToPath(new URL('./.env', import.meta.url)));
} catch {
  /* no .env present */
}

// Plaid environment. Link runs in whichever env the link_token is minted in, so this is the
// single source of truth for "Link connects to sandbox". sandbox | production.
const PLAID_ENV = process.env.PLAID_ENV ?? 'sandbox';
const PLAID_BASE = `https://${PLAID_ENV}.plaid.com`;
const CLIENT_ID = process.env.PLAID_CLIENT_ID ?? '';
const SECRET = process.env.PLAID_SECRET ?? '';
const ATTESTOR_URL = process.env.ATTESTOR_URL ?? 'http://localhost:8788';
const PORT = Number(process.env.BROKER_PORT ?? 8789);

if (!CLIENT_ID || !SECRET) {
  console.warn('[broker] PLAID_CLIENT_ID / PLAID_SECRET not set — Plaid calls will fail.');
}

// sessionId -> access_token. Access tokens are server-side only and NEVER returned to the browser.
const sessions = new Map<string, string>();

async function plaid(path: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  const r = await fetch(`${PLAID_BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: CLIENT_ID, secret: SECRET, ...payload }),
  });
  const j = (await r.json()) as Record<string, unknown>;
  if (!r.ok) throw new Error(`Plaid ${path} ${r.status}: ${JSON.stringify(j).slice(0, 200)}`);
  return j;
}

const app = express();
app.use(cors());
app.use(express.json());

app.get('/health', (_req, res) => res.json({ ok: true }));

// 1) Create a link_token the browser uses to open Plaid Link.
app.post('/api/plaid/link-token', async (_req, res) => {
  try {
    const j = await plaid('/link/token/create', {
      user: { client_user_id: `user-${crypto.randomUUID()}` },
      client_name: 'UNRUGD',
      products: ['identity'],
      country_codes: ['US'],
      language: 'en',
    });
    res.json({ link_token: j.link_token });
  } catch (e) {
    res.status(502).json({ error: (e as Error).message });
  }
});

// 2) Exchange the public_token for an access_token; store it, return only a session handle.
app.post('/api/plaid/exchange', async (req, res) => {
  try {
    const { public_token } = req.body ?? {};
    if (!public_token) return res.status(400).json({ error: 'public_token required' });
    const j = await plaid('/item/public_token/exchange', { public_token });
    const sessionId = crypto.randomUUID();
    sessions.set(sessionId, j.access_token as string);
    res.json({ sessionId }); // access_token deliberately NOT returned
  } catch (e) {
    res.status(502).json({ error: (e as Error).message });
  }
});

// 3) Run attestation: hand the attestor the access_token (+ creds) just-in-time for the call.
app.post('/api/plaid/attest', async (req, res) => {
  try {
    const { sessionId } = req.body ?? {};
    const accessToken = sessionId ? sessions.get(sessionId) : undefined;
    if (!accessToken) return res.status(400).json({ error: 'unknown or missing sessionId' });
    const r = await fetch(`${ATTESTOR_URL}/attest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accessToken, clientId: CLIENT_ID, secret: SECRET }),
    });
    const witness = (await r.json()) as Record<string, unknown>;
    if (!r.ok) throw new Error((witness.error as string) ?? `attestor ${r.status}`);
    res.json(witness); // witness has no access_token / secret
  } catch (e) {
    res.status(502).json({ error: (e as Error).message });
  }
});

app.listen(PORT, () =>
  console.log(`[broker] http://localhost:${PORT}  (plaid: ${PLAID_ENV}, attestor: ${ATTESTOR_URL})`),
);
