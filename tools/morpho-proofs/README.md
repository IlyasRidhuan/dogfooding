# Morpho storage proofs → Noir capsule

Fetches an Ethereum-**mainnet** storage proof for a Morpho position and emits the **Noir capsule JSON**
the Aztec `StorageProof` contract loads (`contracts/storage_proofs`). Two targets:

1. **Lender shares** — `balanceOf[holder]` in a Morpho **Vault V2** (ERC-20 mapping).
2. **Borrower position** — `position[marketId][borrower]` → `borrowShares|collateral` in **Morpho Blue**.

Each is a two-trie proof: the account proof (`keccak(contract)` → `storageRoot`, anchored to the block
`stateRoot`) and the storage proof (`keccak(slotKey)` → the value). The capsule JSON carries both halves
plus the account preimage; the **proof is verified on-chain by the contract** at submit time — this tool
does no off-chain verification.

## Files

- `prove.ts` — pins a block, confirms the slot (Phase 0), `eth_getProof`, writes `artifacts/<name>.capsule.json`.
- `morpho.ts` — addresses, slot math (mapping / nested-mapping), packed-word decode, `marketId` hashing, ABIs.
- `noir_capsule.ts` — converts a proof into the `storage_proof.json` capsule shape (branch/extension nodes only).
- `artifacts/` — outputs (`{lender,borrower}.capsule.json`).

## Run

```bash
npm install
npm run prove        # writes artifacts/{lender,borrower}.capsule.json
npm run typecheck
```

The subjects are **known demo addresses hardcoded in `prove.ts`** (Gauntlet USDC Prime holder; a Morpho
Blue borrower), overridable via env. No log scanning / discovery.

### Env (all optional)

| var | default | purpose |
|-----|---------|---------|
| `RPC_URL` | `https://ethereum-rpc.publicnode.com` | proofs + state reads (tokenless at recent blocks) |
| `BLOCK_NUMBER` | `latest-8` | block to pin (never `latest`) |
| `VAULT` / `HOLDER` | Gauntlet USDC Prime / its holder | lender subject |
| `MARKET_ID` / `BORROWER` | the demo Morpho Blue loan | borrower subject |

> The hardcoded subjects must still have an open position at the pinned block — if one has since closed,
> Phase 0 errors; swap in a fresh known address via env (or edit the constants).

## Phase 0 — empirical slot confirmation

Before proving, `prove.ts` confirms the storage slot against the live view value (`balanceOf` / `position`),
scanning slots 0..30 if the hypothesis (vault 12, Blue 2) misses. Both hold on mainnet today.

## Value interpretation (note)

- **Lender**: the proven value is **shares**, not assets (`convertToAssets(shares)` gives assets at the
  block — a lazily-accrued snapshot). Original principal deposited is not in storage.
- **Borrower**: the proven value is **borrowShares** (+ `collateral`); debt = `borrowShares *
  totalBorrowAssets / totalBorrowShares` (round up), also a lazily-accrued snapshot.

## App capsule fixture (frozen)

The Aztec app consumes `app/src/data/fixtures/morphoBorrowerCapsules.json` — the **poseidon2-keyed**
`Capsule` data the contract loads. It is a **frozen committed artifact** (one fixed demo borrower), so this
toolkit stays pure-EVM (no `@aztec` dependency).

To regenerate it (rarely needed): from `artifacts/borrower.capsule.json`, compute each capsule's
`key = poseidon2_hash(separator, …)` with the **local-v5** `@aztec/foundation` poseidon2 (matching the
contract's `compute_*_capsule_key`; separators 100–103) and `fields` = the serialized Account/Node data.
That step needs the workspace-pinned `@aztec` (not npm-installable), so run it from inside the
aztec-packages monorepo. See the contract's `src/main.nr` for the exact key derivation.
