/**
 * FPC deploy + fund — folded into the app backend (called lazily from quote-routes.mjs / warmed up on
 * backend start). Replaces the old standalone fpc-setup.mjs. Deploys FPCMultiAsset(operator, pubkey)
 * and funds its L2 Fee Juice balance (bridge from L1 anvil + claim), then memoizes the result so it
 * happens ONCE per backend process. No manifest file — the address is served via /api/fpc/operator.
 *
 * The FPC artifact itself is compiled in /aztec-fpc (imported from its target/ below).
 */

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { createAztecNodeClient } from '@aztec/aztec.js/node';
import { EmbeddedWallet } from '@aztec/wallets/embedded';
import { getInitialTestAccountsData } from '@aztec/accounts/testing';
import { Contract } from '@aztec/aztec.js/contracts';
import { loadContractArtifact } from '@aztec/aztec.js/abi';
import { Fr } from '@aztec/aztec.js/fields';
import { L1FeeJuicePortalManager } from '@aztec/aztec.js/ethereum';
import { isL1ToL2MessageReady } from '@aztec/aztec.js/messaging';
import { ProtocolContractAddress } from '@aztec/aztec.js/protocol';
import { createExtendedL1Client } from '@aztec/ethereum/client';
import { FeeJuiceContract } from '@aztec/noir-contracts.js/FeeJuice';
import { createLogger } from '@aztec/foundation/log';
import { GrumpkinScalar } from '@aztec/foundation/curves/grumpkin';
import { operatorPublicKey } from './quote-signer.mjs';

import fpcArtifactJson from '../../../aztec-fpc/target/fpc-FPCMultiAsset.json' with { type: 'json' };

const HERE = dirname(fileURLToPath(import.meta.url));
const KEY_FILE = join(HERE, '.operator-key.json');

const NODE_URL = process.env.AZTEC_NODE_URL ?? 'http://localhost:8080';
const L1_RPC = process.env.L1_RPC_URL ?? 'http://localhost:8545';
// anvil's first prefunded account (default sandbox L1 deployer).
const L1_KEY = process.env.L1_PRIVATE_KEY ?? '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
// Fee Juice to fund the FPC with. 1e21 = 1000 AZT — plenty: the operator gas price is applied app-side
// (feePayment.ts), so the protocol only deducts the real (cheap) base fee and the FPC barely drains
// (per tx it just needs maxFee×gasLimit AVAILABLE). The L1 portal mint is capped per call, so we mint
// enough times to cover FEE_JUICE_AMOUNT then bridge the balance in one shot (below). Bump via
// FPC_FEE_JUICE_AMOUNT if you instead set a high fee at the NETWORK level (then the FPC really spends it).
const FEE_JUICE_AMOUNT = BigInt(process.env.FPC_FEE_JUICE_AMOUNT ?? 10n ** 21n);

const log = createLogger('fpc:deploy');

// Operator signing key — shared with quote-routes.mjs (signs quotes). Persisted so the operator
// identity is stable across backend restarts. Load or mint+persist.
function loadOperatorKey() {
  if (existsSync(KEY_FILE)) {
    return GrumpkinScalar.fromString(JSON.parse(readFileSync(KEY_FILE, 'utf8')).key);
  }
  const key = GrumpkinScalar.random();
  writeFileSync(KEY_FILE, JSON.stringify({ key: key.toString() }, null, 2));
  return key;
}

export const operatorKey = loadOperatorKey();

let fpcPromise = null;

/** Deploy + fund the FPC ONCE per process; returns its address + operator. Memoised on SUCCESS only —
 *  a failed attempt (sandbox/L1 not up yet) clears the memo so the next call retries. */
export function ensureFpc() {
  if (!fpcPromise) {
    fpcPromise = deployAndFund().catch((e) => {
      fpcPromise = null;
      throw e;
    });
  }
  return fpcPromise;
}

async function deployAndFund() {
  const pub = await operatorPublicKey(operatorKey);

  const node = createAztecNodeClient(NODE_URL);
  const wallet = await EmbeddedWallet.create(NODE_URL, { ephemeral: true });
  const [lender, borrower, admin] = await getInitialTestAccountsData();
  // The 5.0.1 sandbox's initial test accounts are the schnorr_initializerless variant —
  // createSchnorrAccount (private_immutable) would derive a DIFFERENT address and the deploy
  // below would fail with "Account ... does not exist on this wallet".
  for (const a of [lender, borrower, admin]) {
    try {
      await wallet.createSchnorrInitializerlessAccount(a.secret, a.salt, a.signingKey);
    } catch (e) {
      log.debug(`test account ${a.address} registration skipped: ${e instanceof Error ? e.message : e}`);
    }
  }
  const deployer = admin.address; // pays deploy + claim fees (prefunded sandbox account)
  const operator = admin.address; // where the user's USDT fee lands

  // 1. Deploy.
  const artifact = loadContractArtifact(fpcArtifactJson);
  const { contract: fpc } = await Contract.deploy(
    wallet,
    artifact,
    [operator, pub.x, pub.y],
    'constructor',
  ).send({ from: deployer });
  const fpcAddress = fpc.address;
  log.info(`FPCMultiAsset deployed at ${fpcAddress}`);

  // 2. Fund the FPC's Fee Juice balance (bridge from L1, claim on L2). The portal's mint is capped at
  //    a fixed amount per call, so mint repeatedly on L1 to accumulate FEE_JUICE_AMOUNT, then bridge
  //    the whole balance in one deposit (mint=false uses the existing L1 balance).
  const l1Client = createExtendedL1Client([L1_RPC], L1_KEY);
  const portal = await L1FeeJuicePortalManager.new(node, l1Client, log);
  const tokenManager = portal.getTokenManager();
  const mintAmount = await tokenManager.getMintAmount();
  const mintsNeeded = (FEE_JUICE_AMOUNT + mintAmount - 1n) / mintAmount; // ceil
  log.info(`minting ${mintsNeeded} × ${mintAmount} fee juice on L1 to fund ${FEE_JUICE_AMOUNT}...`);
  for (let i = 0n; i < mintsNeeded; i++) {
    await tokenManager.mint(l1Client.account.address, 'fpc-funder');
  }
  const claim = await portal.bridgeTokensPublic(fpcAddress, FEE_JUICE_AMOUNT, /* mint */ false);
  const msgHash = Fr.fromHexString(claim.messageHash);

  // Sandbox mines ON-DEMAND: advance L1 (confirm the deposit) + produce L2 blocks (a throwaway deploy)
  // until the bridged L1->L2 message is consumable, then claim.
  const mineL1 = (n) =>
    l1Client.request({ method: 'anvil_mine', params: [`0x${n.toString(16)}`] }).catch(() => {});
  await mineL1(4);
  let ready = await isL1ToL2MessageReady(node, msgHash);
  for (let i = 0; i < 12 && !ready; i++) {
    await Contract.deploy(wallet, artifact, [operator, pub.x, pub.y], 'constructor').send({ from: deployer });
    await mineL1(2);
    ready = await isL1ToL2MessageReady(node, msgHash);
  }
  if (!ready) throw new Error('bridge message never became consumable (sandbox block production?)');

  const feeJuice = await FeeJuiceContract.at(ProtocolContractAddress.FeeJuice, wallet);
  await feeJuice.methods
    .claim(fpcAddress, claim.claimAmount, claim.claimSecret, new Fr(claim.messageLeafIndex))
    .send({ from: deployer });
  log.info(`FPC fee-juice balance funded with ${claim.claimAmount}`);

  return {
    fpcAddress: fpcAddress.toString(),
    operatorAddress: operator.toString(),
    operatorPubKeyX: pub.x.toString(),
    operatorPubKeyY: pub.y.toString(),
  };
}
