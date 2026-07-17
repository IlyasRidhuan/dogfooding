/**
 * Drives the Aztec StorageProof contract's `storage_proof` (private storage path + enqueued public
 * account proof) from the browser.
 *
 * The contract is capsule-driven and the keys are poseidon2(...) matching the local-v5 contract, which
 * the 4.3.0 app can't compute in-browser. So the keys + data are PRECOMPUTED offline
 * (contracts/storage_proofs/precompute-capsules.ts) into morphoBorrowerCapsules.json; here we just wrap
 * each with the deployed contract address. The function ARGS are pure-derived from the capsule fixture.
 */
import { AztecAddress, EthAddress } from '@aztec/aztec.js/addresses';
import { Fr } from '@aztec/aztec.js/fields';
import { Capsule } from '@aztec/aztec.js/tx';

import borrowerCapsule from './fixtures/morphoBorrower.capsule.json';
import precomputed from './fixtures/morphoBorrowerCapsules.json';

interface BorrowerCapsule {
  account: { address: string[]; storage_hash: string[] };
  slot: { value: string[]; value_length: string };
  slot_key: string[];
  root: string[];
  storage_node_length: string;
  account_node_length: string;
}
const cap = borrowerCapsule as unknown as BorrowerCapsule;

const hex = (bytes: number[]) => '0x' + bytes.map((b) => b.toString(16).padStart(2, '0')).join('');
const trunc = (h: string) => (h.length <= 18 ? h : `${h.slice(0, 10)}…${h.slice(-6)}`);
/** Rebuild a 32-byte hash hex from the capsule's 4 little-endian u64 limbs (inverse of bytesToU64s). */
function limbsToHashHex(limbs: string[]): string {
  const bytes: number[] = [];
  for (const limb of limbs) {
    let v = BigInt(limb);
    for (let j = 0; j < 8; j++) {
      bytes.push(Number(v & 0xffn));
      v >>= 8n;
    }
  }
  return hex(bytes);
}

/**
 * Decoded view of exactly what the storage_proof attests — for the "what we'll prove" modal.
 * The leaf value is the packed Morpho `Position` word: borrowShares (low 128) | collateral (high 128).
 */
export function getStorageProofDisplay() {
  const valueLen = Number(cap.slot.value_length);
  let word = 0n; // the leaf value, big-endian over the significant bytes
  for (let i = 0; i < valueLen; i++) {
    word = (word << 8n) | BigInt(Number(cap.slot.value[i]));
  }
  const mask = (1n << 128n) - 1n;
  return {
    contract: hex(cap.account.address.map(Number)), // Morpho Blue (revealed via the public account proof)
    slotKey: trunc(hex(cap.slot_key.map(Number))),
    borrowShares: (word & mask).toString(),
    collateral: (word >> 128n).toString(),
    leafValue: trunc('0x' + word.toString(16).padStart(2, '0')),
    storageRoot: trunc(limbsToHashHex(cap.account.storage_hash)),
    stateRoot: trunc(limbsToHashHex(cap.root)),
    storageNodes: Number(cap.storage_node_length),
    accountNodes: Number(cap.account_node_length),
  };
}

/** The four storage_proof() args, derived from the hardcoded fixture (no poseidon2 needed). */
export function loadStorageProofArgs() {
  const addressHex = '0x' + Buffer.from(cap.account.address.map((v) => Number(v))).toString('hex');
  return {
    ethAddress: EthAddress.fromString(addressHex), // the Morpho Blue contract (revealed via the public proof)
    slotKey: cap.slot_key.map((v) => Number(v)), // [u8;32]
    slotContents: { value: cap.slot.value.map((v) => Number(v)), value_length: Number(cap.slot.value_length) },
    root: cap.root.map((v) => BigInt(v)), // eth_storage_root = block stateRoot [u64;4]
  };
}

/** Wrap the precomputed (key, data) pairs with the deployed StorageProof address → Capsule[]. */
export function buildStorageProofCapsules(contractAddress: AztecAddress): Capsule[] {
  return (precomputed.capsules as { key: string; fields: string[] }[]).map(
    (c) => new Capsule(contractAddress, Fr.fromString(c.key), c.fields.map((f) => Fr.fromString(f))),
  );
}
