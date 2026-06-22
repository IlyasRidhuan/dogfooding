/**
 * FPC quote signing — framework-agnostic functions, folded into the app backend (app/server/backend.ts).
 *
 * Holds the operator's Schnorr signing key (SERVER-SIDE ONLY, via fpc-deploy.mjs) and signs fee quotes
 * the browser passes to `FPCMultiAsset.fee_entrypoint`. The FPC itself is deployed + funded lazily by
 * fpc-deploy.mjs (ensureFpc) — so the backend owns the FPC address; the browser fetches it from
 * getOperator() and the signed quotes from getQuote(). This file lives under aztec-fpc/v5/ so its
 * `@aztec/*` imports resolve to local-v5 via the node_modules symlink even though the backend's own
 * node_modules is npm 4.3.0. Only local-v5 produces the `[Field;4]` limbs v0.4.0 verify_signature wants.
 */

import { Fr } from '@aztec/foundation/curves/bn254';
import { createAztecNodeClient } from '@aztec/aztec.js/node';
import { signQuote, MAX_QUOTE_TTL_SECONDS } from './quote-signer.mjs';
import { operatorKey, ensureFpc } from './fpc-deploy.mjs';

const NODE_URL = process.env.AZTEC_NODE_URL ?? 'http://localhost:8080';
const QUOTE_TTL_SECONDS = BigInt(process.env.FPC_QUOTE_TTL ?? 1800); // < MAX_QUOTE_TTL_SECONDS (3600)
// Convert the Fee Juice cost (fj_amount, in AZT base units) to a USDT charge at a fixed AZT/USDT rate.
//   Fee Juice is the 18-decimal native asset: 1 AZT = 1e18 fj base units.
//   USDT is 4-decimal: $1 = 1e4 base units.
//   Rate: 1 AZT = $0.02 USDT  (override cents via FPC_USDT_CENTS_PER_AZT).
// => aa_payment(USDT base) = ceil( fj_amount(base) * (0.02 * 1e4) / 1e18 ) = ceil( fj * 200 / 1e18 ).
const USDT_BASE_PER_AZT = (BigInt(process.env.FPC_USDT_CENTS_PER_AZT ?? 2) * 10000n) / 100n; // $0.02 -> 200 base units
const FJ_BASE_PER_AZT = 10n ** 18n;

// +600 headroom for the per-request valid_until nudge below (keeps quotes unique without exceeding the cap).
if (QUOTE_TTL_SECONDS + 600n > MAX_QUOTE_TTL_SECONDS) {
  throw new Error(`FPC_QUOTE_TTL ${QUOTE_TTL_SECONDS} (+600 nudge) exceeds the contract cap ${MAX_QUOTE_TTL_SECONDS}`);
}
let quoteCounter = 0; // keeps sequential quote preimages distinct (the contract pushes the quote hash as a nullifier)

const node = createAztecNodeClient(NODE_URL);

// valid_until MUST be anchored to the CHAIN's clock, not wall time: the contract checks
// `anchor_ts <= valid_until <= anchor_ts + 3600` against the tx's anchor block timestamp, and the
// sandbox chain clock can be well ahead of real time. So read the latest L2 block timestamp.
async function chainTimestamp() {
  const block = await node.getBlock(await node.getBlockNumber());
  const ts = block?.timestamp ?? block?.header?.globalVariables?.timestamp;
  if (ts == null) throw new Error('could not read latest block timestamp');
  return BigInt(ts);
}

/** Ensures the FPC is deployed + funded, then returns its address + operator (+ pubkey). The browser
 *  uses fpc_address / operator_address; the deploy happens here on first call (memoised). */
export async function getOperator() {
  const f = await ensureFpc();
  return {
    fpc_address: f.fpcAddress,
    operator_address: f.operatorAddress,
    pubkey_x: f.operatorPubKeyX,
    pubkey_y: f.operatorPubKeyY,
  };
}

/** Sign a fee quote for the (backend-owned) FPC. Inputs: 0x-hex user + accepted-asset, decimal
 *  fj_amount. Returns the JSON the app passes to fee_entrypoint. Throws on bad input (caller → 400). */
export async function getQuote({ user, acceptedAsset, fjAmount }) {
  if (!user || !acceptedAsset || !fjAmount) {
    throw new Error('required: user, accepted_asset, fj_amount');
  }
  const fjFeeAmount = BigInt(fjAmount);
  if (fjFeeAmount <= 0n) throw new Error('fj_amount must be positive');

  const { fpcAddress } = await ensureFpc();
  // ceil(fj * USDT_BASE_PER_AZT / FJ_BASE_PER_AZT) — fee juice (AZT) -> USDT at 1 AZT = $0.02.
  const aaPaymentAmount =
    (fjFeeAmount * USDT_BASE_PER_AZT + FJ_BASE_PER_AZT - 1n) / FJ_BASE_PER_AZT;
  const nudge = BigInt(quoteCounter++ % 600);
  const validUntil = (await chainTimestamp()) + QUOTE_TTL_SECONDS + nudge;

  const quote = await signQuote(operatorKey, {
    fpcAddress: Fr.fromHexString(fpcAddress),
    acceptedAsset: Fr.fromHexString(acceptedAsset),
    fjFeeAmount,
    aaPaymentAmount,
    validUntil,
    userAddress: Fr.fromHexString(user),
  });

  return {
    fpc: fpcAddress,
    user,
    accepted_asset: acceptedAsset,
    fj_fee_amount: fjFeeAmount.toString(),
    aa_payment_amount: aaPaymentAmount.toString(),
    valid_until: validUntil.toString(),
    quote_sig: quote.quoteSig, // [s.lo, s.hi, e.lo, e.hi] as 0x-hex
  };
}
