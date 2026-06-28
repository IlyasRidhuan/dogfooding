# aztec-fpc (trimmed)

A minimal, v5-ported slice of [NethermindEth/aztec-fpc](https://github.com/NethermindEth/aztec-fpc)
that lets the lending app pay L2 transaction fees in its own USDT token instead of Fee Juice.

The upstream repo is a full multi-asset paymaster operator stack (attestation + top-up services, SDK,
docker, a vendored token standard). We only need the **FPC contract + a quote signer**, so everything
else was deleted. This was cloned, ported to our local-v5 toolchain, then trimmed in place.

## Contents

- `contracts/fpc/` — the `FPCMultiAsset` Noir contract (private `fee_entrypoint` only; cold-start /
  bridge deferred). Deps point at the local-v5 monorepo + the app's own `Token`. The aztec-packages
  path is **not** hard-coded: edit `contracts/fpc/Nargo.toml.template` and generate `Nargo.toml` with
  the repo-root `scripts/configure-nargo.sh` (see the top-level README → *Configure dependency paths*).
  Compile from here: `~/.aztec/versions/local-v5/bin/aztec compile --workspace`.
- `target/fpc-FPCMultiAsset.json` — compiled artifact; the app's binding
  (`app/src/aztec/artifacts/FPCMultiAsset.ts`) imports it.
- `v5/` — the operator-side helpers, all **folded into the app backend** (`app/server/backend.ts`).
  They run on local-v5 via the `v5/node_modules` symlink → monorepo (Node resolves a module's imports
  relative to that module, so the backend — whose own `node_modules` is npm 4.3.0 — still gets local-v5
  here):
  - `fpc-deploy.mjs` — `ensureFpc()`: deploys + Fee-Juice-funds the FPC **lazily, once per backend
    process** (memoised), and holds the operator Schnorr key (`.operator-key.json`). No manifest file —
    the address is served over HTTP.
  - `quote-routes.mjs` — `getOperator()` / `getQuote()`, exposed by the backend as
    `GET /api/fpc/operator` (FPC address + operator) and `GET /api/fpc/quote` (signed quote).
  - `quote-signer.mjs` — the low-level signing (Schnorr→`[Field;4]` limbs); `verify-signer.mjs` self-test.

## Run (dev)

Everything is in the backend now — just start it (warms up the FPC deploy in the background):

```
cd ../app/server && node backend.ts   # Plaid relay + /api/fpc/* (deploys+funds the FPC, holds the operator key)
```

The app's browser side (`app/src/aztec/fpc/feePayment.ts`) fetches the FPC address + quotes from the
backend and routes every user `.send()` through the FPC, falling back to default Fee Juice if the
backend/FPC is down. Needs the sandbox + L1 (anvil) up for the deploy/fund.

Why a separate folder and a symlink: our `local-v5` build is newer than any tagged release, and the
signer/deploy need that exact `@aztec/foundation` (`toLimbFields` / `messageField` Schnorr). See the
`fpc-v5-port` memory for the full porting notes.

Why a separate folder and a symlink: our `local-v5` build is newer than any tagged release, and the
signer needs that exact `@aztec/foundation` (`toLimbFields` / `messageField` Schnorr). See the
`fpc-v5-port` memory for the full porting notes.
