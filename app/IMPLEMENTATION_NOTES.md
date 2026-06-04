# UNRUGD — implementation notes

> **UNRUGD** — UNcollateralised, Reputation-based loans Using Genuine credentials for DeFi.
> Privacy-preserving lending: borrowers underwritten on reputation, lenders deposit into a
> single USDC pool by buying shares.

This is the production scaffold built from the Broadsheet hi-fi designs in
`../broadsheet-*.jsx`. The visual layer is final; integrations are stubbed
behind typed interfaces.

## Stack

- **Vite + React 18 + TypeScript**, strict mode.
- **CSS Modules-friendly**: tokens are TS constants (`src/tokens/index.ts`),
  applied via inline style props. There are no stray hex values or font names
  anywhere outside `tokens/`.
- **React Router 6** for navigation. The full graph follows the README's
  flow map (see `src/App.tsx`).
- Local font hosting under `public/fonts/` (Aztec design system).

## Where the real integrations attach

Every external dependency lives behind a typed `*.Api` interface in
`src/data/integrations.ts`. Mock implementations resolve immediately with
fixture-shaped values from `src/data/fixtures.ts`. Replace each `// TODO`
in `integrations.ts` with the production adapter — no screen imports a
provider directly.

### `wallet: WalletApi` — `src/data/integrations.ts`
Borrower / lender wallet connection and tx signing.
- `connect()` → real connector flow (RainbowKit / wagmi / viem).
- `signMessage()` / `signAndSend()` → real signer.
- `getAddress()` / `getUsdcBalance()` → live wallet reads.
Consumed by: `O1Landing`, `Chrome` header (wallet pill), `PayScreen`,
`L3Confirm`, `DepositScreen`, `LenderOverviewScreen`.

### `proofs: ProofsApi` — `src/data/integrations.ts`
Local zk-proof generation pipeline.
- `listSources()` returns current source state.
- `generate(key)` kicks off proof generation locally.
- `upload(key, file)` ingests payroll PDFs, tax transcripts, etc.
Consumed by: `O2ConnectChecklist`, `O3GenerateProofs`, `O4ScoreReveal`.

Privacy invariant: nothing leaves the device until the loan is signed.
The mock honours this — only the *result* (boolean / score range) ever
flows out.

### `loans: LoansApi` — `src/data/integrations.ts`
Borrower-side loan book + disbursal.
- `list()` / `get(id)` — read the user's loans (status, schedule, balances).
- `quote({ amount, termMonths, cadence })` — single rate; do **not** add
  tiers / tranches / risk bands; the design enforces one rate.
- `sign(loanId)` — disburse + record on-chain.
- `pay(loanId)` — schedule or pay a payment.
Consumed by: `L1ClassicForm`, `L2LiveTerms`, `L3Confirm`,
`DashboardScreen`, `PayScreen`, `ReceiptScreen`, `P3LoanComplete`.

### `pool: PoolApi` — `src/data/integrations.ts`
ERC4626-style USDC pool (lender side).
- `getPool()` — pool snapshot (size, NAV, APY, utilisation, buffer,
  size distribution).
- `getPosition()` — current lender's position, shares, cost basis.
- `getSharePrice()` — live NAV feed (yield accrues here; there is
  nothing to "claim").
- `deposit(usdc)` / `withdraw(shares)` — share-based.
Consumed by: `LE1PoolDetail`, `DepositScreen`, `LenderOverviewScreen`.

Share math invariants (do not break):
```
sharesPurchased = depositAmount / sharePrice
positionValue   = sharesOwned   × sharePrice
yieldEarned     = positionValue − costBasis
```

## Design-system invariants

These are encoded in the tokens module and components. Don't bypass them:

- **One accent** — `T.accent` (deep teal `#1E5145`) is the only
  active/positive colour. `T.accent2` (oxblood `#8B1A2A`) is only used for
  footnote markers and late/default borders, **and as a fill only on the
  "in default" badge**.
- **Type pairing** — `F.serif` (Arizona Serif Light) for headlines and
  monetary figures; `F.text` (Arizona Text) for body; `F.sans` (Oracle)
  for buttons / nav / labels; `F.mono` (MD Thermochrome, uppercase,
  tracked) for metadata labels and figures in tables.
- **Diamonds, not bars** — progress is always `ProgressDiamonds` (filled
  paid / hollow current / faint upcoming). Only exception: the thin
  reputation meter on the dashboard.
- **Section openers** — every section is `◆ LABEL ────────`
  (`SectionOpener`). No bare labels.
- **No imagery, icons, photography.** Text + hairlines + diamonds.
- **Four loan statuses only.** `on-track | late | default | paid`.
  `StatusBadge` enforces this through `LoanStatus`.
- **Single product, single rate.** No tiers, tranches, or risk bands.

## Open seams worth naming explicitly

- **Settings** route is a placeholder mapping to `DashboardScreen`.
  The settings screen isn't in the hi-fi handoff yet.
- **Withdraw** action on the lender overview is wired to the deposit
  flow only; the withdraw confirmation flow isn't designed yet.
- **Receipt → PDF** — `GhostBtn "Download receipt"` is currently a no-op.
  Wire it to the loans API (`pay()` already returns a `txHash`).
- **Reputation** — the route shows R1 + R2 side by side inside Chrome.
  The R1/R2 panels themselves are 460×560 standalone artboards per the
  handoff; they can be hoisted into other contexts unchanged.

## Running

```bash
npm install
npm run dev          # http://localhost:5173
npm run build
npm run typecheck
```
