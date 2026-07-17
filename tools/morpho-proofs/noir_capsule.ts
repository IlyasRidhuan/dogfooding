/**
 * Converts an eth_getProof result (account proof + ONE storage slot proof) + the block
 * into the `storage_proof.json` shape consumed by the Aztec StorageProof Noir contract
 * (see contracts/storage_proofs). Node-parsing logic mirrors the upstream fetcher:
 * branch (17 items) and extension (2 items) nodes only — throws on a leaf in the path.
 */
import { fromRlp, hexToBytes, type Hex } from 'viem';

const MAX_ACCOUNT_PATH = 15;
const MAX_STORAGE_PATH = 10;

function padTo(arr: number[], len: number) {
  return [...arr, ...Array(len - arr.length).fill(0)].slice(0, len);
}
function toBytes(hex: Hex) {
  return Array.from(hexToBytes(hex));
}
/** 32 big-endian bytes → 4 little-endian u64 limbs (Noir layout). */
function bytesToU64s(bytes: number[]) {
  const padded = padTo(bytes, 32);
  return Array.from({ length: 4 }, (_, i) => {
    let val = 0n;
    for (let j = 0; j < 8; j++) {
      val += BigInt(padded[i * 8 + j]) << BigInt(j * 8);
    }
    return val.toString();
  });
}
function toBytesAndLen(val: bigint) {
  if (val === 0n) {
    return { bytes: [0], length: 0 };
  }
  let hex = val.toString(16);
  if (hex.length % 2) {
    hex = '0' + hex;
  }
  const bytes = toBytes(`0x${hex}`);
  return { bytes, length: bytes.length };
}

function parseNode(rlp: Hex) {
  const decoded = fromRlp(rlp) as Hex[];
  const node = {
    rows: Array(16).fill(0).map(() => Array(32).fill(0)),
    row_exist: Array(16).fill(false),
    node_type: 0,
  };
  if (decoded.length === 17) {
    for (let i = 0; i < 16; i++) {
      if (decoded[i] !== '0x') {
        node.row_exist[i] = true;
        node.rows[i] = padTo(toBytes(decoded[i]), 32);
      }
    }
  } else if (decoded.length === 2) {
    const keyBytes = toBytes(decoded[0]);
    const prefix = keyBytes[0];
    if (prefix >> 4 >= 2) {
      throw new Error('Unsupported: leaf node in proof path (Noir capsule format handles branch/extension only)');
    }
    node.node_type = 1;
    node.rows[0][0] = prefix >> 4;
    node.rows[0][8] = prefix & 0x0f;
    node.rows[0][16] = keyBytes.length - 1;
    for (let i = 1; i < keyBytes.length && i < 32; i++) {
      node.rows[1][i - 1] = keyBytes[i];
    }
    node.rows[2] = padTo(toBytes(decoded[1]), 32);
    node.row_exist[0] = node.row_exist[1] = node.row_exist[2] = true;
  }
  return node;
}

function parseProof(proof: Hex[], maxLen: number) {
  const nodes = proof.slice(0, -1).slice(0, maxLen).map(parseNode);
  while (nodes.length < maxLen) {
    nodes.push({ rows: Array(16).fill(0).map(() => Array(32).fill(0)), row_exist: Array(16).fill(false), node_type: 0 });
  }
  return nodes;
}
function nodeToLibFormat(n: { rows: number[][]; row_exist: boolean[]; node_type: number }) {
  return { rows: n.rows.map(bytesToU64s), row_exist: n.row_exist, node_type: String(n.node_type) };
}

export interface CapsuleInputs {
  contract: Hex;
  nonce: bigint;
  balance: bigint;
  storageHash: Hex;
  codeHash: Hex;
  accountProof: Hex[];
  slotKey: Hex; // 32-byte storage key (keccak path preimage)
  slotValue: bigint;
  storageProof: Hex[];
  stateRoot: Hex;
  blockNumber: bigint;
}

/** Build the storage_proof.json object the Noir StorageProof contract's capsule builder expects. */
export function buildNoirCapsuleJson(i: CapsuleInputs) {
  const accountPathLen = i.accountProof.length - 1;
  const storagePathLen = i.storageProof.length - 1;
  if (accountPathLen > MAX_ACCOUNT_PATH) {
    throw new Error(`account path ${accountPathLen} exceeds Noir MAX ${MAX_ACCOUNT_PATH}`);
  }
  if (storagePathLen > MAX_STORAGE_PATH) {
    throw new Error(`storage path ${storagePathLen} exceeds Noir MAX ${MAX_STORAGE_PATH}`);
  }
  const nonce = toBytesAndLen(i.nonce);
  const balance = toBytesAndLen(i.balance);
  const slotValue = toBytesAndLen(i.slotValue);
  return {
    account_nodes: parseProof(i.accountProof, MAX_ACCOUNT_PATH).map(nodeToLibFormat),
    account_node_length: String(accountPathLen),
    storage_nodes: parseProof(i.storageProof, MAX_STORAGE_PATH).map(nodeToLibFormat),
    storage_node_length: String(storagePathLen),
    account: {
      nonce: padTo(nonce.bytes, 8).map(String),
      nonce_length: String(nonce.length),
      balance: padTo(balance.bytes, 32).map(String),
      balance_length: String(balance.length),
      address: toBytes(i.contract).map(String),
      storage_hash: bytesToU64s(toBytes(i.storageHash)),
      code_hash: bytesToU64s(toBytes(i.codeHash)),
    },
    slot: { value: padTo(slotValue.bytes, 32).map(String), value_length: String(slotValue.length) },
    slot_key: toBytes(padSlotKey(i.slotKey)).map(String),
    root: bytesToU64s(toBytes(i.stateRoot)),
    block_number: String(i.blockNumber),
  };
}

function padSlotKey(slotKey: Hex): Hex {
  return ('0x' + slotKey.slice(2).padStart(64, '0')) as Hex;
}
