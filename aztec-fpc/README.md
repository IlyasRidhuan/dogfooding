# aztec-fpc (trimmed)

A minimal, v5-ported slice of [NethermindEth/aztec-fpc](https://github.com/NethermindEth/aztec-fpc)
that lets the lending app pay L2 transaction fees in its own USDT token instead of Fee Juice.

The upstream repo is a full multi-asset paymaster operator stack (attestation + top-up services, SDK,
docker, a vendored token standard). We only need the **FPC contract + a quote signer**, so everything
else was deleted. This was cloned, ported to v5, then trimmed in place.

## Contents

- `contracts/fpc/` — the `FPCMultiAsset` Noir contract (private `fee_entrypoint` only; cold-start /
  bridge deferred). Deps: `aztec-nr` as a git dependency pinned to `v5.2.0` + the app's own `Token`.
  Compile from here: `aztec compile --workspace`.
- `target/fpc-FPCMultiAsset.json` — compiled artifact; the app's binding
  (`app/src/aztec/artifacts/FPCMultiAsset.ts`) imports it.

The operator-side helpers live in the app backend at `app/server/fpc/`:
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

The signer/deploy need a v5 `@aztec/foundation` (`toLimbFields` / `messageField` Schnorr) — the app's
npm 5.0.1 packages, which the backend resolves naturally. (Pre-release this required a node_modules
symlink into a local source build; that machinery is gone.)
