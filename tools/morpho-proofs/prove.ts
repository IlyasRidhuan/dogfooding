/**
 * prove.ts — fetch an Ethereum-mainnet storage proof for a known Morpho position and emit the Noir
 * capsule JSON the Aztec StorageProof contract consumes:
 *   1. Lender shares — balanceOf[holder] in a Morpho Vault V2
 *   2. Borrower loan  — position[marketId][borrower] (borrowShares|collateral) in Morpho Blue
 *
 * Pins a recent block (never "latest"), confirms the slot empirically against the live view value
 * (Phase 0), fetches eth_getProof, and writes artifacts/<name>.capsule.json. The proof's validity is
 * checked ON-CHAIN by the StorageProof contract at submit time — there is no off-chain verifier here.
 *
 * Subjects are the known demo addresses below; override any via env.
 * Env (all optional): RPC_URL, BLOCK_NUMBER, VAULT, HOLDER, MARKET_ID, BORROWER.
 */
import { createPublicClient, http, type Hex } from 'viem';
import { mainnet } from 'viem/chains';
import { mkdirSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

import { buildNoirCapsuleJson } from './noir_capsule.ts';
import {
  MORPHO_BLUE, VAULT_ABI, BLUE_ABI,
  vaultShareKey, positionBaseSlot, addSlot, decodePackedBorrow,
  mappingSlotAddr, BLUE_POSITION_SLOT, VAULT_BALANCEOF_SLOT,
} from './morpho.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT = join(__dirname, 'artifacts');
const RPC_URL = process.env.RPC_URL || 'https://ethereum-rpc.publicnode.com';
const client = createPublicClient({ chain: mainnet, transport: http(RPC_URL) });

// Known demo subjects (override via env). proofs are pinned to a recent block, so the position must
// still be open then — if a hardcoded one has since closed, swap in a fresh known address.
const VAULT = (process.env.VAULT as Hex) || '0x8c106EEDAd96553e64287A5A6839c3Cc78afA3D0'; // Gauntlet USDC Prime
const HOLDER = (process.env.HOLDER as Hex) || '0xD8b444aC665b0DE3a9135aD7BE1A45f88ac97b3c';
const MARKET_ID = (process.env.MARKET_ID as Hex) || '0x3274643db77a064abd3bc851de77556a4ad2e2f502f4f0c80845fa8f909ecf0b';
const BORROWER = (process.env.BORROWER as Hex) || '0x6554874f13F5e953aEe06FF38B501CF233e8f438';

// ---------------------------------------------------------------------------
// Phase 0 — empirical slot confirmation
// ---------------------------------------------------------------------------

/** Confirm the vault share slot: find s in 0..30 where storage[keccak(holder,s)] == balanceOf(holder). */
async function confirmVaultSlot(vault: Hex, holder: Hex, shares: bigint, pin: bigint): Promise<bigint> {
  for (const s of [VAULT_BALANCEOF_SLOT, ...range(0n, 30n)]) {
    const key = mappingSlotAddr(holder, s);
    const word = BigInt((await client.getStorageAt({ address: vault, slot: key, blockNumber: pin }))!);
    if (word === shares && shares !== 0n) {
      return s;
    }
  }
  throw new Error('could not confirm vault balanceOf slot in 0..30');
}

/** Confirm Blue position slot: find s where storage[base(s)+1] decodes to (borrowShares, collateral). */
async function confirmBlueSlot(marketId: Hex, borrower: Hex, bShares: bigint, collateral: bigint, pin: bigint): Promise<bigint> {
  for (const s of [BLUE_POSITION_SLOT, ...range(0n, 30n)]) {
    const base = positionBaseSlot(marketId, borrower, s);
    const word = BigInt((await client.getStorageAt({ address: MORPHO_BLUE, slot: addSlot(base, 1n), blockNumber: pin }))!);
    const d = decodePackedBorrow(word);
    if (d.borrowShares === bShares && d.collateral === collateral && word !== 0n) {
      return s;
    }
  }
  throw new Error('could not confirm Blue position slot in 0..30');
}

function range(a: bigint, b: bigint): bigint[] {
  const out: bigint[] = [];
  for (let i = a; i <= b; i++) {
    out.push(i);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Proof assembly → Noir capsule
// ---------------------------------------------------------------------------

/** Pin a recent block and read its stateRoot (the capsule's `root`). */
async function pinBlock(): Promise<{ pin: bigint; stateRoot: Hex }> {
  const latest = await client.getBlockNumber();
  const pin = process.env.BLOCK_NUMBER ? BigInt(process.env.BLOCK_NUMBER) : latest - 8n; // a few back for finality margin
  const block = await client.getBlock({ blockNumber: pin });
  return { pin, stateRoot: block.stateRoot as Hex };
}

function writeCapsule(name: string, inputs: Parameters<typeof buildNoirCapsuleJson>[0]) {
  mkdirSync(OUT, { recursive: true });
  const capsule = buildNoirCapsuleJson(inputs);
  writeFileSync(join(OUT, `${name}.capsule.json`), JSON.stringify(capsule, null, 2));
}

async function proveLender(pin: bigint, stateRoot: Hex) {
  const shares = (await client.readContract({ address: VAULT, abi: VAULT_ABI, functionName: 'balanceOf', args: [HOLDER], blockNumber: pin })) as bigint;
  const slot = await confirmVaultSlot(VAULT, HOLDER, shares, pin);
  const key = vaultShareKey(HOLDER, slot);

  const proof = await client.getProof({ address: VAULT, storageKeys: [key], blockNumber: pin });
  writeCapsule('lender', {
    contract: VAULT, nonce: BigInt(proof.nonce), balance: BigInt(proof.balance), storageHash: proof.storageHash, codeHash: proof.codeHash,
    accountProof: proof.accountProof as Hex[], slotKey: key, slotValue: shares, storageProof: proof.storageProof[0].proof as Hex[],
    stateRoot, blockNumber: pin,
  });
  console.log(`  lender: vault=${VAULT} holder=${HOLDER} slot=${slot} shares=${shares}`);
}

async function proveBorrower(pin: bigint, stateRoot: Hex) {
  const pos = (await client.readContract({ address: MORPHO_BLUE, abi: BLUE_ABI, functionName: 'position', args: [MARKET_ID, BORROWER], blockNumber: pin })) as readonly [bigint, bigint, bigint];
  const [, borrowShares, collateral] = pos;
  const slot = await confirmBlueSlot(MARKET_ID, BORROWER, borrowShares, collateral, pin);
  const slotKey = addSlot(positionBaseSlot(MARKET_ID, BORROWER, slot), 1n); // base+1 = borrowShares|collateral

  const proof = await client.getProof({ address: MORPHO_BLUE, storageKeys: [slotKey], blockNumber: pin });
  writeCapsule('borrower', {
    contract: MORPHO_BLUE, nonce: BigInt(proof.nonce), balance: BigInt(proof.balance), storageHash: proof.storageHash, codeHash: proof.codeHash,
    accountProof: proof.accountProof as Hex[], slotKey, slotValue: BigInt(proof.storageProof[0].value), storageProof: proof.storageProof[0].proof as Hex[],
    stateRoot, blockNumber: pin,
  });
  console.log(`  borrower: market=${MARKET_ID.slice(0, 10)}… borrower=${BORROWER} slot=${slot} borrowShares=${borrowShares} collateral=${collateral}`);
}

async function main() {
  console.log(`RPC ${RPC_URL}`);
  const { pin, stateRoot } = await pinBlock();
  console.log(`Pinned block ${pin}\n`);
  for (const [name, fn] of [['lender', proveLender], ['borrower', proveBorrower]] as const) {
    try {
      await fn(pin, stateRoot);
    } catch (e) {
      console.error(`  [${name}] FAILED: ${(e as Error).message}`);
    }
  }
  console.log(`\nCapsules written to ${OUT}`);
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
