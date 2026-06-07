# tls-attestor

A self-hosted TLS-fetching attestor: does a **real HTTPS/TLS request** (GET or POST), selects
the personal credit account from a Plaid `/identity` response, extracts `balances.limit` and the
account-holder name, and emits `Prover.toml` for the **`tier_100`** circuit in
`../plaid_credit_check` (credit limit >= 100), so the credit-limit proof runs over data from a
**genuine TLS session** instead of a fabricated payload. Target a different tier by changing
`MIN_CREDIT_LIMIT` + `TIER_DIR` at the top of `tls_attestor.ts`.

Remove this when we actually implement a genuinely independent zktls attestor - Proxy or MPC

Config + secrets live in `.env` (gitignored; see `.env.example`). For Plaid, auth goes in the
POST **body** (`client_id` + `secret` + `access_token`), referenced as `${VAR}` in `POST_BODY`.

```sh
npm install
node tls_attestor.ts                  # real TLS POST to Plaid -> Prover.toml (tier_100)
cp Prover.toml ../plaid_credit_check/tier_100/Prover.toml
(cd ../plaid_credit_check/tier_100 && aztec-nargo execute witness)   # witness solves on real data
```

`extract.ts` is a standalone parser for the same Plaid response (no TLS, no signing) — useful
for testing the credit-account selection against a saved sample. Run it with `node extract.ts`
(Node >=23.6 strips the types natively; no build step).

## What this is and is NOT

- ✅ Makes the **TLS session real** — the data genuinely comes from a server over TLS
  (the script logs the server certificate as evidence).
- ❌ Provides **NO attestor independence**. It signs with `sk = 1` (pubkey = the secp256k1
  generator G), which is exactly the placeholder key `plaid_credit_check` pins — so it's
  drop-in and changes nothing outside this folder, but the "attestor" is anyone. A borrower
  could run this and attest any value. **This is not a trustworthy attestation.**
