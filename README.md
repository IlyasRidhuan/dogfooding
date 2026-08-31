# UNRUGD — privacy-preserving lending on Aztec

**UN**collateralised, **R**eputation-based loans **U**sing **G**enuine credentials for **D**eFi.

Borrowers are underwritten on reputation (no collateral) and draw from a single
USDC pool; lenders deposit into that pool by buying ERC-4626-style shares. Loans,
credit lines and balances live in **private** notes; the pool's accounting is
**public**. Built on [Aztec](https://aztec.network) (aztec.js / Noir, v5.2.0).

> Status: dogfooding prototype. Runs against a local Aztec sandbox with
> deploy-on-boot test contracts.

## Layout

```
contracts/lending_pool/        Noir workspace (one contract per package)
  token_contract/              ARC-403 token (USDC asset + pool shares)
  vault_contract/              AIP-4626 vault — deposits, shares, loan accounting
  lending_contract/            credit lines, draw-down, repayment (private notes)
contracts/credit_agency/       private credit scores + homomorphic strike accumulator
contracts/reputation/          attestation notes, recursive Honk proof verification
contracts/storage_proofs/      Ethereum MPT storage-proof verifier (Morpho positions)
aztec-fpc/                     fee-payment contract — pay L2 tx fees in the app's token
app/                           Vite + React 18 + TS frontend (aztec.js in the browser)
  server/                      Express backend: FPC operator + Plaid capture (port 8789)
  src/aztec/                   bootstrap, contract artifacts, proving-flow hook
  src/screens/  src/components/  src/tokens/   UI (see app/IMPLEMENTATION_NOTES.md)
zktls-poc/                     zkTLS credit-attestation circuits + blind relay (own README)
tools/morpho-proofs/           eth_getProof → Noir capsule fixtures for storage_proofs
docs/                          cross-origin isolation + zkTLS circuit writeups
```

Two call paths converge on `lending`: the funds path (`lending → vault → token`)
and the underwriting path (`lending → credit_agency → reputation`). The
`lending_pool` members are wired via path dependencies in that workspace;
`credit_agency`, `reputation` and `storage_proofs` are standalone Nargo packages
compiled separately.

## Prerequisites

- Node 24+ (the backend runs `.ts` files natively — needs ≥ 23.6) and the
  [Aztec toolchain](https://docs.aztec.network) (`aztec`, `aztec-nargo`) at
  **v5.2.0** — must match the app's `@aztec/*` deps
  (`aztec-up install 5.2.0 && aztec-up use 5.2.0`).
- A running sandbox: `aztec start --local-network` (defaults to
  `http://localhost:8080`; the v5 CLI renamed the old `--sandbox` flag).

The contracts depend on `aztec-nr` (and, for reputation, the monorepo's
`bb_proof_verification`) as **git dependencies pinned to the `v5.2.0` tag** —
no local aztec-packages checkout is needed; nargo fetches them on first compile.

## Contracts

Five compile roots: `contracts/lending_pool` and `aztec-fpc` are workspaces
(`aztec compile --workspace`); `contracts/credit_agency`, `contracts/reputation`
and `contracts/storage_proofs` are standalone packages (`aztec compile`). E.g.:

```bash
cd contracts/lending_pool
aztec compile --workspace          # compiles + transpiles public bytecode
aztec codegen target -o ../../app/src/aztec/artifacts   # generate typed TS
```

Notes:
- **A fresh clone must compile all five roots once before running the app.** The
  committed `app/src/aztec/artifacts/*.ts` wrappers import each package's
  gitignored `target/*.json`, and the backend loads `aztec-fpc/target/` at boot —
  so the Noir toolchain is required even if you never touch a contract.
- Use **`aztec compile`**, not `aztec-nargo compile` — only the former transpiles
  public functions to AVM bytecode (codegen fails otherwise).
- Re-run compile + codegen **every time** you change a contract, or the app's
  artifacts will drift from the deployed bytecode (causes selector / "existing
  nullifier" errors).

## App

```bash
cd app
yarn install         # nodeLinker: node-modules (.yarnrc.yml) — PnP breaks the wasm deps
yarn dev             # http://localhost:5173
yarn typecheck
yarn build
```

Fee-paying flows (deposit, repay) also need the backend running:

```bash
cd app/server
yarn install
node backend.ts      # http://localhost:8789
```

Plaid credentials (optional — only the bank-connect flow needs them) go in
`app/server/.env`, copied from `.env.example`. zkPassport needs no config: dev
mode is pinned in code, you just scan with the ZKPassport app's mock passport.

On first load the app connects an embedded wallet (preset sandbox test accounts:
`lender` / `borrower` / `admin`), deploys Token + Vault + Shares + Reputation +
CreditAgency + Lending + StorageProof, wires them, and caches the addresses. The
wallet persists to IndexedDB and addresses to `localStorage`, so **subsequent
refreshes reconnect instead of redeploying**.

If you restart the sandbox, its on-chain state is wiped — clear the app's cache so
it redeploys cleanly: DevTools → Application → **Clear site data** (removes the
`unrugd.addresses.v7` key and the IndexedDB wallet store), then reload.

Note: `app/package.json` pins `zod` to 4.4.3 via yarn `resolutions` — the zod
4.5.x line (Aug 2026) overflows the call stack building `@aztec/stdlib` schemas.
Drop the pin once upstream fixes it.

## Notable bits

- `src/aztec/index.ts` — boot: connect, deploy-or-reconnect, the `AztecEnv` handles.
- `src/aztec/useProvingFlow.ts` + `src/components/ProvingModal.tsx` — a modal that
  shows the real circuits (app functions + private kernels) and gate counts as a
  tx is proven, labelling public vs private calls.
- `vite.config.ts` — Aztec-specific browser setup: `vite-plugin-node-polyfills`
  (process/Buffer), COOP/COEP headers for `SharedArrayBuffer`, and
  `optimizeDeps.exclude` for the wasm-bearing packages.

See `app/IMPLEMENTATION_NOTES.md` for the design system and integration seams.
