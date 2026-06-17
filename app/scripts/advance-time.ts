/*
 * ~~~ CLAUDE GENERATED SCRIPT ~~~
 * This advances time to test the late/cured/default flows, and has a --mark option to update
 * public loan state once payment due dates pass. See below for usage.
 * MW Notes: The timestamp warping is irreversible, so restart the network and clear site data
 * after use. This also assumes DEFAULT_GRACE_SECS is 30 days and will need changing if the value
 * in the lending contract changes.
 * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
 * 
 * Advance the local Aztec sandbox clock (and optionally sweep loans into late/default) so you can
 * exercise the late / default loan flow without waiting real days. The loan lifecycle is time-gated
 * (a payment is LATE after its period, DEFAULT after the period + the 30-day grace), and sandbox
 * block timestamps only move with real time — so this warps L1 (Anvil) time via the rollup cheat
 * codes; the L2 block timestamp follows.
 *
 *   yarn tsx scripts/advance-time.ts [days] [--mark]
 *
 *   yarn tsx scripts/advance-time.ts 40            # warp ~40d (Weekly period + 30-day grace)
 *   yarn tsx scripts/advance-time.ts 40 --mark     # warp, then mark overdue loans late / past-grace default
 *   yarn tsx scripts/advance-time.ts 0  --mark     # don't warp, just sweep at the current time
 *
 * Env: AZTEC_NODE_URL (default http://localhost:8080), L1_RPC_URL (default :8545).
 *      --mark also needs LENDING_ADDRESS=0x...  (DevTools > Application > Local Storage >
 *      unrugd.addresses.v1, the "lending" field — or the "Lending deployed to:" boot log).
 *
 * Pick `days` to clear what you're testing, from the loan's start: LATE/cure > one period
 * (~8 Weekly, ~2 Daily); DEFAULT > period + 30 (~37 Weekly, ~31 Daily, ~60 Monthly).
 */
import { createAztecNodeClient } from '@aztec/aztec.js/node';
import { createAztecNodeDebugClient } from '@aztec/stdlib/interfaces/client';
import { AztecAddress } from '@aztec/aztec.js/addresses';
import { EthCheatCodes, RollupCheatCodes } from '@aztec/ethereum/test';
import { DateProvider } from '@aztec/foundation/timer';
import { EmbeddedWallet } from '@aztec/wallets/embedded';
import { getInitialTestAccountsData } from '@aztec/accounts/testing';
import { LendingContract, LendingContractArtifact } from '../src/aztec/artifacts/Lending';
import { displayId, fetchLoanNotes, fetchLoanStatus, LoanStatusCode, markDefault, markLoanLate } from '../src/data/loans';

const NODE_URL = process.env.AZTEC_NODE_URL ?? 'http://localhost:8080';
const L1_RPC_URL = process.env.L1_RPC_URL ?? 'http://localhost:8545';
const DEFAULT_GRACE_SECS = 30n * 86_400n; // mirrors the contract global

// One shared node client (normal `node_*` RPC). The debug client (`nodeDebug_mineBlock`) can't be
// merged in — it uses a different RPC namespace and only knows mineBlock — so it's created at its
// single use site below.
const node = createAztecNodeClient(NODE_URL);

const argv = process.argv.slice(2);
const doMark = argv.includes('--mark');
const dayArg = argv.find((a) => !a.startsWith('--'));
const days = Number(dayArg ?? 40);

async function main() {
  if (!Number.isFinite(days) || days < 0) throw new Error(`bad days arg: "${dayArg}"`);
  const dateProvider = new DateProvider();
  const eth = new EthCheatCodes([L1_RPC_URL], dateProvider);

  const { rollupAddress } = await node.getL1ContractAddresses();
  const rollup = RollupCheatCodes.create([L1_RPC_URL], { rollupAddress }, dateProvider);
  const { slotDuration } = await rollup.getConfig();
  // Slots to warp: from `days`, or 1 for a no-warp --mark so mineBlock lands on a fresh slot.
  const slots = days > 0 ? Math.ceil(Math.round(days * 86_400) / Number(slotDuration)) : doMark ? 1 : 0;

  if (slots > 0) {
    const tsBefore = await eth.lastBlockTimestamp();
    console.log(`advancing ${slots} slot(s) of ${slotDuration}s (~${days}d) from L1 ts ${tsBefore} ...`);
    // Prevents rolling back
    await rollup.markAsProven();
    await rollup.advanceSlots(slots);
    // Produce an L2 block AT the new time. Without it the latest block — and therefore any tx's
    // anchor — stays ~MAX_TX_LIFETIME (1 day) behind the warped chain time, so the node rejects every
    // tx as expired ("Invalid expiration timestamp"). advanceSlots leaves us on the fresh slot it needs.
    await createAztecNodeDebugClient(NODE_URL).mineBlock();
    const tsAfter = await eth.lastBlockTimestamp();
    console.log(`done: +${tsAfter - tsBefore}s (~${((tsAfter - tsBefore) / 86_400).toFixed(1)}d), L2 block mined`);
  }

  if (doMark) await markLoans(eth);
  else console.log('Done. Act in-app, or pass --mark to sweep late/default now.');
}

/* Sweep the borrower's active loans: mark overdue ones LATE, and past-grace ones DEFAULT. Mirrors
 * the contract's gating (mark_loan_late / mark_default), driven from the warped chain time. */
async function markLoans(eth: EthCheatCodes) {
  const lendingAddr = process.env.LENDING_ADDRESS;
  if (!lendingAddr) {
    throw new Error(
      '--mark needs the lending address: LENDING_ADDRESS=0x... yarn tsx ... ' +
        '(DevTools > Application > Local Storage > unrugd.addresses.v1, "lending" field).',
    );
  }

  // Current (warped) chain time, for the late/default decision below.
  const nowSec = await eth.lastBlockTimestamp();
  const wallet = await EmbeddedWallet.create(NODE_URL, { ephemeral: true });
  const addr = AztecAddress.fromString(lendingAddr);
  const instance = await node.getContract(addr);
  if (!instance) {
    throw new Error(`no contract found at ${lendingAddr} — wrong address, or the sandbox was restarted (clear site data + redeploy).`);
  }
  await wallet.registerContract(instance, LendingContractArtifact);
  // Allows for note discovery from the lending contract
  await wallet.registerSender(addr, 'lending');

  const [, borrower, admin] = await getInitialTestAccountsData();
  for (const acct of [borrower, admin]) {
    try {
      await wallet.createSchnorrAccount(acct.secret, acct.salt);
    } catch {
      /* already registered */
    }
  }
  const lending = LendingContract.at(addr, wallet);

  const now = BigInt(nowSec);
  // Note discovery on a fresh sync can lag; retry until the borrower's loans show up.
  let loans = await fetchLoanNotes(lending, borrower.address);
  for (let i = 0; loans.length === 0 && i < 8; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    loans = await fetchLoanNotes(lending, borrower.address);
  }
  console.log(`\nsweeping ${loans.length} active loan(s) at chain ts ${now}:`);

  for (const l of loans) {
    const id = displayId(l.loanIdHex);
    const code = await fetchLoanStatus(lending, borrower.address, l.loanIdHex);
    if (code === LoanStatusCode.CLOSED || code === LoanStatusCode.DEFAULT) {
      console.log(`  ${id}: status ${code} (closed/defaulted) — skip`);
      continue;
    }
    // Due date of the current unpaid installment (matches repay's current_due).
    const due = l.startTs + BigInt(l.paymentsMade + 1) * l.freqSecs;
    if (now > due + DEFAULT_GRACE_SECS) {
      await markDefault(lending, l.loanIdHex, admin.address);
      console.log(`  ${id}: past grace (due ${due}) — marked DEFAULT`);
    } else if (now > due) {
      if (code === LoanStatusCode.LATE) {
        console.log(`  ${id}: already LATE — skip`);
      } else {
        await markLoanLate(lending, l.loanIdHex, admin.address);
        console.log(`  ${id}: overdue (due ${due}) — marked LATE`);
      }
    } else {
      console.log(`  ${id}: due ${due}, not overdue — skip`);
    }
  }
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
