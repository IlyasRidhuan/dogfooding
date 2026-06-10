// Attestor server — the independent zkTLS attestor as an HTTP service.
//
// It holds NO Plaid credentials of its own. The backend hands it the access_token (+ the
// client_id/secret needed for the one call) just-in-time; the attestor does the real TLS
// /identity request, signs the attestation (sk=1), and returns the circuit witness. The
// browser then proves locally over that witness.
//
// (Fidelity note: a real zkTLS attestor never sees the caller's secret — it observes at the
// TLS/MPC layer. This HTTP simulation can't reproduce that, so the secret transits for the
// monitored call. The roles are still separated: the backend owns Plaid; this is the monitor.)
//
// Run: node server.ts   (Node >=23.6, native type stripping)

import express from 'express';
import { attest } from './attest.ts';

const app = express();
app.use(express.json());

app.get('/health', (_req, res) => res.json({ ok: true }));

app.post('/attest', async (req, res) => {
  try {
    const { accessToken, clientId, secret } = req.body ?? {};
    if (!accessToken || !clientId || !secret) {
      return res.status(400).json({ error: 'accessToken, clientId and secret are required' });
    }
    const witness = await attest({ accessToken, clientId, secret });
    // Log only non-sensitive metadata (never the token/secret/witness bytes).
    console.log(`[attestor] ${witness.account.name}: limit ${witness.limit} -> tier_${witness.tier}`);
    res.json(witness);
  } catch (e) {
    console.error('[attestor] error:', (e as Error).message);
    res.status(502).json({ error: (e as Error).message });
  }
});

const PORT = Number(process.env.ATTESTOR_PORT ?? 8788);
app.listen(PORT, () => console.log(`[attestor] listening on http://localhost:${PORT}`));
