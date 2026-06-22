// Backend — the app's backend (the "caller" side of the Plaid connection).
//
// It is the ONLY holder of the Plaid client_id/secret/access_token. None of those EVER leave the
// process — the browser only gets a sessionId (Plaid Link) and, from /api/plaid/capture, a
// ciphertext_attestation witness + display metadata (NO secrets). It owns the Plaid relationship:
//   POST /api/plaid/link-token    -> create a Hosted Link session; return { hosted_link_url, link_token }
//   POST /api/plaid/hosted-status -> poll /link/token/get; on completion exchange the public_token and
//                                    return a sessionId
//   POST /api/plaid/capture       -> make the authenticated /identity/get call TUNNELLED through the
//                                    independent key-blind relay, merge the relay's signed ciphertext
//                                    commitment into a ciphertext_attestation witness, and return
//                                    { witness, display }. The browser then PROVES the witness.
//
// TRUST MODEL — the relay MUST run as a SEPARATE process / a separate trust domain. The integrity
// guarantee (server-identity = relay-attested SNI, content-integrity = the relay's per-record
// ciphertext commitments) only holds if THIS backend does NOT have the relay's signing key: the relay
// forwards ciphertext key-blind and signs {host, record_commitments, time} independently. The backend
// holds the Plaid creds + sees the plaintext it fetched (it made the call), but the PROOF the browser
// generates reveals only [owner_id, min_credit_limit, name_commitment] — the plaintext never goes
// on-chain and never reaches the browser as plaintext.
//
// CAPTURE ENGINE: an in-process Node TLS 1.2 / AES-128-GCM capturer (`./capture_tls12.ts`). Real Plaid
// is TLS 1.2 + ECDHE-RSA-AES128-GCM-SHA256, which Node's tls.connect negotiates natively; the capturer
// dials the relay over a WebSocket itself and the relay returns its signed commitment frame.
//
// Run: node backend.ts   (Node >=23.6, native type stripping)

import express from 'express';
import cors from 'cors';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { captureTls12 } from './capture_tls12.ts';
// FPC quote signing (folded in from the standalone signer). This module lives under aztec-fpc/v5/ so
// its @aztec/* imports resolve to local-v5 via that dir's node_modules symlink — the operator key
// stays server-side here, never in the browser.
import { getOperator, getQuote } from '../../aztec-fpc/v5/quote-routes.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));

try {
  process.loadEnvFile(join(__dirname, '.env'));
} catch {
  /* no .env present */
}

// Plaid environment. Link runs in whichever env the link_token is minted in, so this is the
// single source of truth for "Link connects to sandbox". sandbox | production.
const PLAID_ENV = process.env.PLAID_ENV ?? 'sandbox';
const PLAID_BASE = `https://${PLAID_ENV}.plaid.com`;
const CLIENT_ID = process.env.PLAID_CLIENT_ID ?? '';
const SECRET = process.env.PLAID_SECRET ?? '';
const PORT = Number(process.env.BACKEND_PORT ?? 8789);

// Capture wiring. The in-process Node capturer dials the SEPARATE blind relay over a WebSocket; the
// relay tunnels (key-blind) to the Plaid target and signs the commitment.
const RELAY_URL = process.env.RELAY_URL ?? 'ws://127.0.0.1:9443';
// The host:port the relay should dial, e.g. sandbox.plaid.com:443.
const RELAY_TARGET = process.env.RELAY_TARGET ?? 'sandbox.plaid.com:443';
// The SNI + Host header (must match the circuit's PINNED_HOST). The relay reads the SNI off the
// cleartext ClientHello to attest the server identity.
const CAPTURE_SNI = process.env.CAPTURE_SNI ?? 'sandbox.plaid.com';
// Verify the server certificate. Set CAPTURE_REJECT_UNAUTHORIZED=0 to allow a self-signed target.
const CAPTURE_REJECT_UNAUTHORIZED = process.env.CAPTURE_REJECT_UNAUTHORIZED !== '0';

if (!CLIENT_ID || !SECRET) {
  console.warn('[backend] PLAID_CLIENT_ID / PLAID_SECRET not set — Plaid calls will fail.');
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

// FPC fee-quote signing (operator key held server-side). The browser fetches the operator pubkey at
// FPC deploy time and a signed quote per fee-paying tx; see app/src/aztec/fpc/feePayment.ts.
app.get('/api/fpc/operator', async (_req, res) => {
  try {
    res.json(await getOperator());
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : String(e) });
  }
});

app.get('/api/fpc/quote', async (req, res) => {
  try {
    res.json(
      await getQuote({
        user: req.query.user,
        acceptedAsset: req.query.accepted_asset,
        fjAmount: req.query.fj_amount,
      }),
    );
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : String(e) });
  }
});

// 1) Create a Hosted Link session. `hosted_link: {}` makes Plaid host the Link UI at its own URL
//    (no cross-origin iframe embedded in our page), so the whole app can be cross-origin-isolated.
//    We return BOTH the hosted_link_url (browser opens it) and the link_token (browser polls with it).
//    Polling approach: no completion_redirect_uri / dashboard allowlist needed.
app.post('/api/plaid/link-token', async (_req, res) => {
  try {
    const j = await plaid('/link/token/create', {
      user: { client_user_id: `user-${crypto.randomUUID()}` },
      client_name: 'UNRUGD',
      products: ['identity'],
      country_codes: ['US'],
      language: 'en',
      hosted_link: {},
    });
    res.json({ hosted_link_url: j.hosted_link_url, link_token: j.link_token });
  } catch (e) {
    res.status(502).json({ error: (e as Error).message });
  }
});

// 1b) Poll the status of a Hosted Link session via /link/token/get. The response carries a
//     `link_sessions` array; we inspect the most recent session:
//       - completed   -> session.results.item_add_results[].public_token (or legacy on_success.public_token)
//                        We exchange that public_token for an access_token, store it under a new
//                        sessionId, and return { status:'complete', sessionId }.
//       - user exit / error -> session.on_exit.error -> return { status:'error', error }.
//       - otherwise (no finished session yet) -> { status:'pending' }.
app.post('/api/plaid/hosted-status', async (req, res) => {
  try {
    const { link_token } = req.body ?? {};
    if (!link_token) return res.status(400).json({ error: 'link_token required' });

    const j = await plaid('/link/token/get', { link_token });
    const linkSessions = (j.link_sessions as Array<Record<string, unknown>> | undefined) ?? [];
    if (linkSessions.length === 0) return res.json({ status: 'pending' });

    // Most recent session last; scan from newest for a definitive (complete/error) outcome.
    for (let i = linkSessions.length - 1; i >= 0; i--) {
      const s = linkSessions[i];

      // Completed: find a public_token in results.item_add_results[*] (preferred) or on_success.
      const results = s.results as { item_add_results?: Array<Record<string, unknown>> } | undefined;
      const itemAdds = results?.item_add_results ?? [];
      let publicToken: string | undefined;
      for (const r of itemAdds) {
        if (typeof r.public_token === 'string') {
          publicToken = r.public_token;
          break;
        }
      }
      if (!publicToken) {
        const onSuccess = s.on_success as { public_token?: unknown } | undefined;
        if (onSuccess && typeof onSuccess.public_token === 'string') publicToken = onSuccess.public_token;
      }
      if (publicToken) {
        const ex = await plaid('/item/public_token/exchange', { public_token: publicToken });
        const sessionId = crypto.randomUUID();
        sessions.set(sessionId, ex.access_token as string);
        return res.json({ status: 'complete', sessionId });
      }

      // Errored / user-exited session: surface the Plaid error so the browser can stop polling.
      const onExit = s.on_exit as { error?: unknown } | undefined;
      if (onExit && onExit.error) {
        return res.json({ status: 'error', error: onExit.error });
      }
    }

    // A session exists but is neither complete nor errored yet -> still in progress.
    return res.json({ status: 'pending' });
  } catch (e) {
    res.status(502).json({ error: (e as Error).message });
  }
});

// 2) Capture: authenticated /identity/get TUNNELLED through the key-blind relay using the in-process
//    Node TLS 1.2 / AES-GCM capturer, which merges the relay's signed commitment into the witness.
//    Returns { witness, display }. NO creds in the response.
app.post('/api/plaid/capture', async (req, res) => {
  try {
    const { sessionId } = req.body ?? {};
    // Resolve the access_token from the Hosted Link connect session (stored at exchange time).
    const accessToken = sessionId ? sessions.get(sessionId) : undefined;
    if (!accessToken) {
      return res.status(400).json({ error: 'unknown or missing sessionId — connect a bank first' });
    }
    if (!CLIENT_ID || !SECRET) return res.status(502).json({ error: 'PLAID_CLIENT_ID / PLAID_SECRET not set' });

    // Build the authenticated POST body.
    const postBody = JSON.stringify({ client_id: CLIENT_ID, secret: SECRET, access_token: accessToken });

    // Capture in-process: dial the SEPARATE key-blind relay over a WebSocket, run TLS 1.2 / AES-GCM
    // over the tunnel, decrypt the response (self-check), and assemble the witness with the relay's
    // signed commitment merged into `att`. The backend never signs — the relay holds the only key.
    const { witness, display, plaintext } = await captureTls12({
      relayUrl: RELAY_URL,
      target: RELAY_TARGET,
      servername: CAPTURE_SNI,
      hostHeader: CAPTURE_SNI,
      postPath: '/identity/get',
      postBody,
      rejectUnauthorized: CAPTURE_REJECT_UNAUTHORIZED,
    });

    // Display for the UI modal: decrypted holder name + credit limit + relay-attested host + relay
    // pubkey/alg + n_records/time (all derived from the witness's merged `att`). PII the backend
    // already saw (it made the call); the proof keeps it private on-chain. `plaintext` is dropped
    // here (server-side only — used for the self-check inside captureTls12).
    void plaintext;
    res.json({
      witness,
      display: {
        ...display,
        nRecords: witness.att.n_records,
        time: witness.att.time,
      },
    }); // NO client_id / secret / access_token
  } catch (e) {
    res.status(502).json({ error: (e as Error).message });
  }
});

app.listen(PORT, () => {
  console.log(
    `[backend] http://localhost:${PORT}  (plaid: ${PLAID_ENV}, capture: in-process Node TLS1.2/AES-GCM via relay @ ${RELAY_URL})`,
  );
  // Warm up the FPC deploy+fund in the background so it's ready by the first fee-paying tx (lazy +
  // memoised, so this just front-runs the work). Non-fatal: needs the sandbox + L1 up; if they're not,
  // the first /api/fpc/* request retries, and the app falls back to Fee Juice meanwhile.
  getOperator()
    .then((f) => console.log(`[backend] FPC ready at ${f.fpc_address} (operator ${f.operator_address})`))
    .catch((e) => console.warn(`[backend] FPC warmup deferred: ${e instanceof Error ? e.message : e}`));
});
