/* FPC fee payment — pay an L2 tx fee in a token (our USDT) instead of Fee Juice.
 *
 * This is the browser side of the ported NethermindEth/aztec-fpc (see /aztec-fpc + memory fpc-v5-port).
 * It runs on the app's local-v5 aztec.js (the vite aliases point @aztec/* at the monorepo). The
 * operator's signing key NEVER reaches here — we just fetch a signed quote from the app backend and
 * hand its limbs to `fee_entrypoint`.
 *
 * Split of concerns (all the Node parts live in the app backend now):
 *   - backend `/api/fpc/operator` — deploys+funds the FPC on first call (aztec-fpc/v5/fpc-deploy.mjs),
 *     returns its address + operator.
 *   - backend `/api/fpc/quote`    — signs the fee quote (aztec-fpc/v5/quote-routes.mjs).
 *   - THIS module (browser)       — fetches the FPC address + a quote, registers the FPC, builds the
 *     FeePaymentMethod.
 *
 * Flow to use it (the caller owns gas estimation because the fee is part of the tx):
 *   1. simulate the action with `fee: { estimateGas: true }` -> { gasLimits, teardownGasLimits }
 *   2. createFpcPaymentMethod({ wallet, user, tokenAddress, estimatedGas })
 *   3. action.send({ from: user, fee: { paymentMethod } })
 * The contract asserts `fj_fee_amount == get_max_gas_cost = maxFeePerGas·gasLimits`, so the quote's
 * fjAmount is derived from the SAME (estimated + buffered) gasLimits we pin into the GasSettings below.
 */

import { AztecAddress } from '@aztec/aztec.js/addresses';
import { Fr } from '@aztec/aztec.js/fields';
import { createAztecNodeClient } from '@aztec/aztec.js/node';
import type { FeePaymentMethod } from '@aztec/aztec.js/fee';
import { ProtocolContractAddress } from '@aztec/aztec.js/protocol';
import { Gas, GasFees, GasSettings } from '@aztec/stdlib/gas';
import type { Wallet } from '@aztec/aztec.js/wallet';
import { FPCMultiAssetContract } from '@/aztec/artifacts/FPCMultiAsset';
import { TokenContract } from '@/aztec/artifacts/Token';
import { AZTEC_NODE_URL } from '@/aztec/config';
import { getAztecEnv } from '@/aztec';

/** Quote signing is served by the app backend (folded in from the standalone signer) — see
 *  app/server/backend.ts `/api/fpc/*`. Same URL/env as the Plaid backend. */
const BACKEND_URL = (import.meta.env.VITE_BACKEND_URL as string | undefined) ?? 'http://localhost:8789';
/** Gas headroom over the estimate (mirrors the Nethermind SDK's standard buffer). */
const GAS_BUFFER = new Gas(5_000, 100_000);
/** Operator's per-L2-gas PRICE for quoting fees, in Fee Juice base units. We price gas at this rate
 *  (rather than the network's much lower min, ~4.3e7) so the USDT fee is meaningful (~$0.38/op @ 1
 *  AZT=$0.02). This is an OPERATOR PRICE, not the protocol cost: maxFeesPerGas is set to it (≥ the
 *  network base, so the tx is valid), the user is quoted/charged it, but the protocol only deducts the
 *  real (cheap) base fee from the FPC — the operator keeps the spread. The network fee is untouched
 *  (so the sandbox still boots). Override via VITE_FPC_FEE_PER_L2_GAS. */
const FEE_PER_L2_GAS = BigInt(
  (import.meta.env.VITE_FPC_FEE_PER_L2_GAS as string | undefined) ?? '2940164153356',
);

/** FPC address + operator, fetched from the backend (which deploys+funds the FPC on first use). The
 *  backend owns the address now — no manifest file. Memoised per session. */
let fpcInfoPromise: Promise<{ fpcAddress: AztecAddress; operatorAddress: AztecAddress }> | null = null;
function fetchFpcInfo() {
  return (fpcInfoPromise ??= (async () => {
    const res = await fetch(new URL('/api/fpc/operator', BACKEND_URL).toString());
    if (!res.ok) throw new Error(`FPC info request failed (${res.status}): ${await res.text()}`);
    const j = (await res.json()) as { fpc_address: string; operator_address: string };
    return {
      fpcAddress: AztecAddress.fromString(j.fpc_address),
      operatorAddress: AztecAddress.fromString(j.operator_address),
    };
  })().catch((e) => {
    fpcInfoPromise = null; // let the next attempt retry (e.g. backend still deploying)
    throw e;
  }));
}

interface QuoteResponse {
  aa_payment_amount: string;
  fj_fee_amount: string;
  valid_until: string;
  quote_sig: string[]; // [s.lo, s.hi, e.lo, e.hi]
}

async function fetchQuote(
  user: AztecAddress,
  acceptedAsset: AztecAddress,
  fjAmount: bigint,
): Promise<QuoteResponse> {
  const url = new URL('/api/fpc/quote', BACKEND_URL);
  url.searchParams.set('user', user.toString());
  url.searchParams.set('accepted_asset', acceptedAsset.toString());
  url.searchParams.set('fj_amount', fjAmount.toString());
  const res = await fetch(url.toString());
  if (!res.ok) {
    throw new Error(`FPC quote request failed (${res.status}): ${await res.text()}`);
  }
  return (await res.json()) as QuoteResponse;
}

/** max_fee in fee juice = maxFeePerGas · gasLimits — must equal the contract's get_max_gas_cost. */
function computeFjAmount(gasLimits: Gas, gasFees: GasFees): bigint {
  return BigInt(gasLimits.daGas) * gasFees.feePerDaGas + BigInt(gasLimits.l2Gas) * gasFees.feePerL2Gas;
}

export interface EstimatedGas {
  gasLimits: Gas;
  teardownGasLimits: Gas;
}

export interface FpcPaymentResult {
  paymentMethod: FeePaymentMethod;
  fjAmount: bigint;
  aaPaymentAmount: bigint;
}

/**
 * Build a FeePaymentMethod that pays the tx fee in `tokenAddress` via the FPC. The user authorizes the
 * FPC to pull `aa_payment_amount` of the token (private->private) to the operator; the FPC fronts the
 * Fee Juice and is set as the fee payer.
 */
export async function createFpcPaymentMethod(opts: {
  wallet: Wallet;
  user: AztecAddress;
  tokenAddress: AztecAddress;
  estimatedGas: EstimatedGas;
}): Promise<FpcPaymentResult> {
  const { wallet, user, tokenAddress, estimatedGas } = opts;
  const node = createAztecNodeClient(AZTEC_NODE_URL);

  const gasLimits = estimatedGas.gasLimits.add(GAS_BUFFER);
  const teardownGasLimits = estimatedGas.teardownGasLimits;
  // Price L2 gas at the operator rate (>= the network base, so maxFeesPerGas is a valid cap). Keep the
  // network's DA fee. Used for BOTH the quoted fjAmount and the tx's maxFeesPerGas, so the contract's
  // get_max_gas_cost == the quoted fj_fee_amount. The protocol still only charges the real base fee.
  const baseFees = await node.getCurrentMinFees();
  const feePerL2Gas = baseFees.feePerL2Gas > FEE_PER_L2_GAS ? baseFees.feePerL2Gas : FEE_PER_L2_GAS;
  const gasFees = new GasFees(baseFees.feePerDaGas, feePerL2Gas);
  const fjAmount = computeFjAmount(gasLimits, gasFees);

  // The backend deploys+funds the FPC; fetch its address + operator (deploys lazily on first call).
  const { fpcAddress, operatorAddress } = await fetchFpcInfo();

  // The FPC was deployed by the backend, so it isn't in this wallet's PXE yet — register it.
  const instance = await node.getContract(fpcAddress);
  if (!instance) {
    throw new Error('FPC not found on the node — is the backend up and the sandbox running?');
  }
  await wallet.registerContract(instance, FPCMultiAssetContract.artifact);
  const fpc = await FPCMultiAssetContract.at(fpcAddress, wallet);
  const token = await TokenContract.at(tokenAddress, wallet);

  const quote = await fetchQuote(user, tokenAddress, fjAmount);
  const aaPaymentAmount = BigInt(quote.aa_payment_amount);
  const validUntil = BigInt(quote.valid_until);
  const quoteSig = quote.quote_sig.map((s) => Fr.fromHexString(s));

  // The borrower authorizes the FPC to move `aaPaymentAmount` USDT from them to the operator.
  const authwitNonce = Fr.random();
  const transferCall = await token.methods
    .transfer_private_to_private(user, operatorAddress, aaPaymentAmount, authwitNonce)
    .getFunctionCall();
  const transferAuthwit = await wallet.createAuthWit(user, { caller: fpcAddress, call: transferCall });

  // Pin the gas settings so the tx's get_max_gas_cost equals the fjAmount we quoted.
  const gasSettings = GasSettings.from({
    gasLimits,
    teardownGasLimits,
    maxFeesPerGas: gasFees,
    maxPriorityFeesPerGas: GasFees.empty(),
  });

  const paymentMethod: FeePaymentMethod = {
    getAsset: async () => ProtocolContractAddress.FeeJuice,
    getFeePayer: async () => fpcAddress,
    getGasSettings: () => gasSettings,
    getExecutionPayload: async () => {
      const payload = await fpc.methods
        .fee_entrypoint(tokenAddress, authwitNonce, fjAmount, aaPaymentAmount, validUntil, quoteSig)
        .request();
      payload.authWitnesses.push(transferAuthwit);
      payload.feePayer = fpcAddress;
      return payload;
    },
  };

  return { paymentMethod, fjAmount, aaPaymentAmount };
}

/** Shape a profile() call returns — just the slice useProvingFlow renders. `fpcFeeAzt`/`fpcFeeUsd` are
 *  attached by fpcProfile so the proving modal can show the fee for this op (it shares the send's
 *  quote). fpcFeeAzt = the real gas cost in AZT (Fee Juice); fpcFeeUsd = the USDT charged at 1 AZT=$0.02. */
interface ProfileResultLike {
  executionSteps: { functionName: string; gateCount?: number }[];
  fpcGasDa?: number; // total tx DA gas (incl. private side effects)
  fpcGasL2?: number; // total tx L2 gas (incl. private side effects)
  fpcFeeAzt?: number;
  fpcFeeUsd?: number;
}
type ProfileMode = 'gates' | 'execution-steps' | 'full';
interface ProfileOpts {
  profileMode: ProfileMode;
  skipProofGeneration?: boolean;
}

/** Minimal slice of a contract interaction — just what the FPC helpers need. */
interface FpcInteraction {
  simulate(opts: {
    from: AztecAddress;
    includeMetadata?: boolean;
  }): Promise<{ gasUsed?: { totalGas: Gas; teardownGas: Gas } }>;
  send(opts: { from: AztecAddress; fee?: { paymentMethod: FeePaymentMethod } }): Promise<unknown>;
  profile(
    opts: ProfileOpts & { from: AztecAddress; fee?: { paymentMethod: FeePaymentMethod } },
  ): Promise<ProfileResultLike>;
}

// Used only if the gas-estimation simulation fails; createFpcPaymentMethod adds GAS_BUFFER on top and
// pins the same limits into the tx, so an over-estimate just means the user is quoted a bit more.
const FALLBACK_GAS_LIMITS = new Gas(20_000, 20_000_000);

/** Estimate gas for `call` and build the FPC FeePaymentMethod (used for BOTH profile + send so the
 *  proving modal shows exactly the circuits the tx will prove). Also returns the estimated TOTAL gas
 *  (DA + L2, private AND public — the basis for the fee) so the modal can surface it. Throws if the
 *  FPC path is unavailable. */
async function buildPaymentMethod(
  call: FpcInteraction,
  from: AztecAddress,
): Promise<FpcPaymentResult & { gasDa: number; gasL2: number }> {
  const env = await getAztecEnv();
  let estimatedGas: EstimatedGas;
  try {
    const sim = await call.simulate({ from, includeMetadata: true });
    estimatedGas = {
      gasLimits: sim.gasUsed?.totalGas ?? FALLBACK_GAS_LIMITS,
      teardownGasLimits: sim.gasUsed?.teardownGas ?? Gas.empty(),
    };
  } catch {
    estimatedGas = { gasLimits: FALLBACK_GAS_LIMITS, teardownGasLimits: Gas.empty() };
  }
  const result = await createFpcPaymentMethod({
    wallet: env.wallet,
    user: from,
    tokenAddress: env.token.address,
    estimatedGas,
  });
  // The estimate (pre-buffer) is the tx's real gas — DA + L2, covering the private side effects too.
  return {
    ...result,
    gasDa: Number(estimatedGas.gasLimits.daGas),
    gasL2: Number(estimatedGas.gasLimits.l2Gas),
  };
}

/**
 * Send a contract interaction paying its fee in USDT via the FPC. The single chokepoint every
 * user-facing `.send()` routes through.
 *
 * GRACEFUL FALLBACK: if anything in the FPC path fails (signer not running, FPC not deployed, quote
 * error, …) it falls back to a normal `.send({ from })` (default Fee Juice) so the app keeps working.
 */
export async function fpcSend(call: FpcInteraction, from: AztecAddress): Promise<unknown> {
  try {
    const { paymentMethod, aaPaymentAmount, fjAmount } = await buildPaymentMethod(call, from);
    // Diagnostic: gas cost in AZT (Fee Juice) + the USDT charged at 1 AZT=$0.02 (pulled from the
    // payer's PRIVATE USDT balance). "Balance too low" on send => payer short on private USDT.
    console.info(
      `[fpc] payer=${from.toString()} gas=${(Number(fjAmount) / 1e18).toPrecision(3)} AZT → $${(Number(aaPaymentAmount) / 1e4).toFixed(4)} USDT`,
    );
    return await call.send({ from, fee: { paymentMethod } });
  } catch (e) {
    console.warn('[fpc] paying the fee in USDT failed — falling back to default Fee Juice:', e);
    return call.send({ from });
  }
}

/**
 * Profile a contract interaction WITH the FPC fee payment, so the proving modal lists the fee circuits
 * (fee_entrypoint + the token-transfer authwit) the real send will prove. Falls back to a bare profile
 * (no fee circuits) if the FPC path is unavailable — matching what fpcSend will then actually send.
 */
export async function fpcProfile(
  call: FpcInteraction,
  from: AztecAddress,
  profileOpts: ProfileOpts,
): Promise<ProfileResultLike> {
  try {
    const { paymentMethod, aaPaymentAmount, fjAmount, gasDa, gasL2 } = await buildPaymentMethod(call, from);
    const prof = await call.profile({ ...profileOpts, from, fee: { paymentMethod } });
    // Attach the tx's gas + fee so the proving modal can display them (same quote the send will use):
    //   fpcGasDa/fpcGasL2 = total tx gas (DA + L2, incl. private side effects) — the fee basis;
    //   fpcFeeAzt = gas cost in AZT (Fee Juice, 18-decimal); fpcFeeUsd = USDT charged at 1 AZT=$0.02.
    return Object.assign(prof, {
      fpcGasDa: gasDa,
      fpcGasL2: gasL2,
      fpcFeeAzt: Number(fjAmount) / 1e18,
      fpcFeeUsd: Number(aaPaymentAmount) / 1e4,
    });
  } catch {
    return call.profile({ ...profileOpts, from });
  }
}
