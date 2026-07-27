# UNRUGD — privacy-preserving lending on Aztec

**UN**collateralised, **R**eputation-based loans **U**sing **G**enuine credentials for **D**eFi.

Borrowers are underwritten on reputation (no collateral) and draw from a single
USDC pool; lenders deposit into that pool by buying ERC-4626-style shares. Loans,
credit lines and balances live in **private** notes; the pool's accounting is
**public**. Built on [Aztec](https://aztec.network) (aztec.js / Noir, v5.0.1).

> Status: dogfooding prototype. Runs against a local Aztec sandbox with
> deploy-on-boot test contracts.

## Layout

```
contracts/lending_pool/        Noir workspace (one contract per package)
  token_contract/              ARC-403 token (USDC asset + pool shares)
  vault_contract/              AIP-4626 vault — deposits, shares, loan accounting
  lending_contract/            credit lines, draw-down, repayment (private notes)
app/                           Vite + React 18 + TS frontend (aztec.js in the browser)
  src/aztec/                   bootstrap, contract artifacts, proving-flow hook
  src/screens/  src/components/  src/tokens/   UI (see app/IMPLEMENTATION_NOTES.md)
```

The `lending` contract calls the `vault`, which calls the `token`; each is its own
Noir package, wired via path dependencies in the workspace.

## Prerequisites

- Node 20+ and the [Aztec toolchain](https://docs.aztec.network) (`aztec`,
  `aztec-nargo`) at **v5.0.1** — must match the app's `@aztec/*` deps
  (`aztec-up install 5.0.1 && aztec-up use 5.0.1`).
- A running sandbox: `aztec start --sandbox` (defaults to `http://localhost:8080`).

The contracts depend on `aztec-nr` (and, for reputation, the monorepo's
`bb_proof_verification`) as **git dependencies pinned to the `v5.0.1` tag** —
no local aztec-packages checkout is needed; nargo fetches them on first compile.

## Contracts

```bash
cd contracts/lending_pool
aztec compile --workspace          # compiles + transpiles public bytecode
aztec codegen target -o ../../app/src/aztec/artifacts   # generate typed TS
```

Notes:
- Use **`aztec compile`**, not `aztec-nargo compile` — only the former transpiles
  public functions to AVM bytecode (codegen fails otherwise).
- Re-run codegen **every time** you change a contract, or the app's artifacts will
  drift from the deployed bytecode (causes selector / "existing nullifier" errors).
- The generated `app/src/aztec/artifacts/*.ts` are committed so running the app
  needs no Noir toolchain.

## App

```bash
cd app
yarn install
yarn dev             # http://localhost:5173
yarn typecheck
yarn build
```

On first load the app connects an embedded wallet (preset sandbox test accounts:
`lender` / `borrower` / `admin`), deploys Token + Vault + Shares + Lending, wires
them, and caches the addresses. The wallet persists to IndexedDB and addresses to
`localStorage`, so **subsequent refreshes reconnect instead of redeploying**.

If you restart the sandbox, its on-chain state is wiped — clear the app's cache so
it redeploys cleanly: DevTools → Application → **Clear site data** (removes the
`unrugd.addresses.v1` key and the IndexedDB wallet store), then reload.

## Notable bits

- `src/aztec/index.ts` — boot: connect, deploy-or-reconnect, the `AztecEnv` handles.
- `src/aztec/useProvingFlow.ts` + `src/components/ProvingModal.tsx` — a modal that
  shows the real circuits (app functions + private kernels) and gate counts as a
  tx is proven, labelling public vs private calls.
- `vite.config.ts` — Aztec-specific browser setup: `vite-plugin-node-polyfills`
  (process/Buffer), COOP/COEP headers for `SharedArrayBuffer`, and
  `optimizeDeps.exclude` for the wasm-bearing packages.

See `app/IMPLEMENTATION_NOTES.md` for the design system and integration seams.
