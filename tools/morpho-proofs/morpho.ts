/**
 * Morpho-specific constants, storage-slot math, and value decoding.
 */
import { encodeAbiParameters, keccak256, type Hex } from 'viem';

// Morpho Blue contract address on Mainnet (chainId 1).
export const MORPHO_BLUE = '0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb' as Hex;

// Storage slots
export const VAULT_BALANCEOF_SLOT = 12n; // Vault V2 ERC-20 balanceOf mapping
export const BLUE_POSITION_SLOT = 2n; // Morpho Blue: mapping(Id => mapping(address => Position))

// Solidity mapping slot: keccak(abi.encode(key, slot)).
export function mappingSlot(key: Hex, slot: bigint): Hex {
  return keccak256(encodeAbiParameters([{ type: 'bytes32' }, { type: 'uint256' }], [pad32(key), slot]));
}
export function mappingSlotAddr(addr: Hex, slot: bigint): Hex {
  return keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [addr, slot]));
}

/** ERC-20 balanceOf[holder] storage key. */
export function vaultShareKey(holder: Hex, slot = VAULT_BALANCEOF_SLOT): Hex {
  return mappingSlotAddr(holder, slot);
}

/**
 * Morpho Blue position is a mapping of mapping: mapping(Id => mapping(address => Position)) position   ← borrower/supplier positions
 * Where struct Position {
 *     uint256 supplyShares;   // slot base+0  (full 256-bit word)
 *     uint128 borrowShares;   // slot base+1, low  128 bits
 *     uint128 collateral;     // slot base+1, high 128 bits
 * }
 * Base slot for (marketId, borrower):
 *   inner = keccak(abi.encode(marketId, positionSlot))
 *   base  = keccak(abi.encode(borrower, inner))
 * Returns base; the Position struct occupies base+0 (supplyShares) and base+1 (borrowShares|collateral).
 */
export function positionBaseSlot(marketId: Hex, borrower: Hex, slot = BLUE_POSITION_SLOT): Hex {
  const inner = mappingSlot(marketId, slot);
  return mappingSlot(borrower, BigInt(inner)); // key=borrower(address) hashed against inner slot
}

/** base+1 packs borrowShares (low 128) | collateral (high 128). */
export function addSlot(base: Hex, delta: bigint): Hex {
  return ('0x' + (BigInt(base) + delta).toString(16).padStart(64, '0')) as Hex;
}

export function decodePackedBorrow(word: bigint): { borrowShares: bigint; collateral: bigint } {
  const mask = (1n << 128n) - 1n;
  return { borrowShares: word & mask, collateral: word >> 128n };
}

function pad32(h: Hex): Hex {
  return ('0x' + h.slice(2).padStart(64, '0')) as Hex;
}

// Minimal ABIs — only the view reads Phase 0 needs (balanceOf for the lender, position for the borrower).
export const VAULT_ABI = [
  { type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] },
] as const;

export const BLUE_ABI = [
  { type: 'function', name: 'position', stateMutability: 'view',
    inputs: [{ type: 'bytes32' }, { type: 'address' }],
    outputs: [{ name: 'supplyShares', type: 'uint256' }, { name: 'borrowShares', type: 'uint128' }, { name: 'collateral', type: 'uint128' }] },
] as const;
