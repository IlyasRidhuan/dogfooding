/* Aztec bootstrap.
 *
 * Persistent wallet + cached addresses, so a browser refresh reconnects instead
 * of redeploying:
 *  - The wallet uses IndexedDB (no `ephemeral`), so accounts and private notes
 *    survive reloads and sync is incremental.
 *  - Deployed contract addresses are cached in localStorage. On boot we `.at()`
 *    them and run a cheap view as a validity probe; if it throws (e.g. the
 *    sandbox was restarted and the contracts are gone) we clear the cache and
 *    deploy fresh.
 *
 * Exports a function and a memoised singleton. getAztecEnv() (called once by the
 * AztecProvider) returns live contract handles.
 */

import { EmbeddedWallet } from '@aztec/wallets/embedded';
import { getInitialTestAccountsData } from '@aztec/accounts/testing';
import { AztecAddress } from '@aztec/aztec.js/addresses';

import { TokenContract } from './artifacts/Token';
import { LendingContract } from './artifacts/Lending';
import { VaultContract } from './artifacts/Vault';
import { ReputationContract } from './artifacts/Reputation';
import { CreditAgencyContract } from './artifacts/CreditAgency';
import { StorageProofContract } from './artifacts/StorageProof';
import { Fr } from '@aztec/aztec.js/fields';
import { SetPublicAuthwitContractInteraction } from '@aztec/aztec.js/authorization';
import { AZTEC_NODE_URL } from './config';
import { usdToBaseUnits, USDC_DECIMALS } from '@/data/money';
import tierTree from './tierTree.json';

type TestAccount = Awaited<ReturnType<typeof getInitialTestAccountsData>>[number];

export interface AztecEnv {
  wallet: EmbeddedWallet;
  // Preset sandbox test accounts. admin deploys; lender/borrower are the personas.
  accounts: { lender: TestAccount; borrower: TestAccount; admin: TestAccount };
  token: TokenContract;
  shares: TokenContract;
  vault: VaultContract;
  lending: LendingContract;
  reputation: ReputationContract;
  creditAgency: CreditAgencyContract;
  // Morpho borrower loan-position proof (recursively verifies the client storage proof + public account proof).
  storageProof: StorageProofContract;
}

// Namespaces the localStorage entry holding the deployed contract addresses. Bump the version suffix
// whenever a contract change makes a cached address stale (new ABI, bytecode, or authorized tier root),
// which forces clients to drop the stale cache and deploy fresh. The current deployed tier root is
// tierTree.root, set once at deploy via set_tier_root.
const ADDRESS_CACHE_KEY = 'unrugd.addresses.v7';

interface CachedAddresses {
  token: string;
  shares: string;
  vault: string;
  lending: string;
  reputation: string;
  creditAgency: string;
  storageProof: string;
}

function loadCachedAddresses(): CachedAddresses | null {
  try {
    const raw = localStorage.getItem(ADDRESS_CACHE_KEY);
    return raw ? (JSON.parse(raw) as CachedAddresses) : null;
  } catch {
    return null;
  }
}

function saveCachedAddresses(a: CachedAddresses): void {
  try {
    localStorage.setItem(ADDRESS_CACHE_KEY, JSON.stringify(a));
  } catch {
    /* storage unavailable — non-fatal, we just redeploy next time */
  }
}

function clearCachedAddresses(): void {
  try {
    localStorage.removeItem(ADDRESS_CACHE_KEY);
  } catch {
    /* ignore */
  }
}

async function bootstrapAztec(): Promise<AztecEnv> {
  // Persistent wallet (IndexedDB): keeps accounts + private notes across reloads.
  const wallet = await EmbeddedWallet.create(AZTEC_NODE_URL);

  const [lender, borrower, admin] = await getInitialTestAccountsData();
  // Register the preset accounts. The 5.0.1 sandbox's initial test accounts are the
  // schnorr_initializerless contract variant — createSchnorrAccount (private_immutable) derives a
  // DIFFERENT address, and later `from: admin.address` fails with "Account ... does not exist on
  // this wallet". Idempotent across reloads: if the persisted wallet already has them, it throws
  // and we ignore it.
  for (const acct of [lender, borrower, admin]) {
    try {
      await wallet.createSchnorrInitializerlessAccount(acct.secret, acct.salt, acct.signingKey);
    } catch {
      /* already registered in the persisted wallet DB */
    }
  }

  const from = admin.address;
  const accounts = { lender, borrower, admin };

  // 1) Reconnect to cached contract addresses and skip the deploy entirely.
  const cached = loadCachedAddresses();
  if (cached) {
    try {
      const token = TokenContract.at(AztecAddress.fromStringUnsafe(cached.token), wallet);
      const shares = TokenContract.at(AztecAddress.fromStringUnsafe(cached.shares), wallet);
      const vault = VaultContract.at(AztecAddress.fromStringUnsafe(cached.vault), wallet);
      const lending = LendingContract.at(AztecAddress.fromStringUnsafe(cached.lending), wallet);
      const reputation = ReputationContract.at(AztecAddress.fromStringUnsafe(cached.reputation), wallet);
      const creditAgency = CreditAgencyContract.at(
        AztecAddress.fromStringUnsafe(cached.creditAgency),
        wallet,
      );
      const storageProof = StorageProofContract.at(
        AztecAddress.fromStringUnsafe(cached.storageProof),
        wallet,
      );
      // Validity probe — a cheap public view. Throws if the sandbox restarted and these contracts no
      // longer exist, OR if the cached deploy predates a contract change, in which case we redeploy.
      // Probing a RECENTLY-ADDED method (total_value_of_loans) means an older cached vault — which also
      // implies stale lending bytecode — fails here and triggers a fresh redeploy without a cache bump.
      await vault.methods.total_value_of_loans().simulate({ from });
      return { wallet, accounts, token, shares, vault, lending, reputation, creditAgency, storageProof };
    } catch {
      clearCachedAddresses();
    }
  }

  // 2) Fresh deploy.
  // USDT, initial supply minted to the lender so they can fund the vault.
  // UNIT CONVENTION: amounts are 4-DECIMAL base units ($1 = 10^4 units; see data/money.ts). The
  // vault share math, loan amortisation, deposits and the UI all scale through that boundary. 10^4
  // stays far below the u128 overflow bound (10^18 overflowed the vault's share math). decimals = 4
  // keeps the metadata honest; the $1M initial supply is minted in base units.
  const { contract: token } = await TokenContract.deploy(
    wallet,
    'USD StableCoin',
    'USDT',
    USDC_DECIMALS,
    usdToBaseUnits(1_000_000), // $1,000,000 in 4dp base units
    lender.address,
  ).send({ from });

  // AIP-4626 vault over USDT.
  const { contract: vault } = await VaultContract.deploy(wallet, token.address, 1).send({ from });

  // Shares token, minted/burned by the vault; must be set on the vault before deposits.
  // decimals = 4 for metadata parity with the asset token; the vault mints raw integer share counts
  // (the UI divides share counts by 10^4 for display — see usePoolSummary).
  const { contract: shares } = await TokenContract.deployWithOpts(
    { method: 'constructor_with_minter', wallet },
    'UNRUGD Pool Shares',
    'unrugdLP',
    USDC_DECIMALS,
    vault.address, // minter = vault
  ).send({ from });
  // Reputation contract: admin deploys, then sets the authorized-tier Merkle root (tier_100 /
  // tier_1000 / tier_10000; the root commits to each tier's (source_id, vk_hash, score) leaf).
  // tier_root is a PublicImmutable set once here via set_tier_root, so a private membership read
  // imposes no tx-expiration window and is readable once this block mines. (zkPassport personhood is
  // a CLIENT-SIDE gate in the app — no on-chain personhood contract; see data/zkpassportVerify.ts.)
  const { contract: reputation } = await ReputationContract.deploy(
    wallet,
    admin.address,
  ).send({ from });
  await reputation.methods.set_tier_root(Fr.fromString(tierTree.root)).send({ from });

  // Credit agency: admin deploys it connected to the reputation contract. The lending pool gates
  // borrowing through the agency (which owns the reputation relationship), not reputation directly.
  const { contract: creditAgency } = await CreditAgencyContract.deploy(
    wallet,
    admin.address,
    reputation.address,
  ).send({ from });

  // Finish wiring the vault and lending contracts. Lending connects to the credit agency.
  const { contract: lending } = await LendingContract.deploy(
    wallet,
    vault.address,
    creditAgency.address,
  ).send({ from });
  await vault.methods.set_shares_token(shares.address).send({ from });
  await vault.methods.set_lending_contract(lending.address).send({ from });
  // The lending contract files credit strikes on default (complete_strike) -- allow-list it.
  await creditAgency.methods.set_striker(lending.address, true).send({ from });

  // Bootstrap balances. Amounts are 4dp base units (see data/money.ts), matching the vault share
  // math and draw_down. The initial supply sits with the lender, so fund the personas from there:
  // borrower gets $100k spending money, admin gets $200k.
  // The borrower's funds go to their PRIVATE balance: repay pulls the payment from the private
  // balance (transfer_private_to_public), and loan disbursements only cover the principal — without
  // private funds the interest portion eventually fails with "Balance too low".
  await token.methods
    .transfer_public_to_private(lender.address, borrower.address, usdToBaseUnits(100_000), 0)
    .send({ from: lender.address });
  await token.methods
    .transfer_public_to_public(lender.address, admin.address, usdToBaseUnits(200_000), 0)
    .send({ from: lender.address });
  // Give the lender PRIVATE USDT too. The FPC pays tx fees via transfer_private_to_private, pulling
  // from the payer's PRIVATE balance — without this the lender (deposit/withdraw/mark) has only public
  // USDT and every FPC-paid lender tx fails "Balance too low". (The borrower already gets $100k private
  // above; the operator/admin only RECEIVES fees, so it needs no private seed.)
  await token.methods
    .transfer_public_to_private(lender.address, lender.address, usdToBaseUnits(50_000), 0)
    .send({ from: lender.address });

  // Admin seeds the pool with $100k immediately so loans are fundable from the first session. Same
  // authwit pattern as DepositScreen: transfer_public_to_public is #[authorize_once], so the vault
  // (the caller) needs a public authwit from the admin for this exact pull, keyed by the same nonce.
  const seedAmount = usdToBaseUnits(100_000);
  const seedNonce = Fr.random();
  const seedPull = token.methods.transfer_public_to_public(
    admin.address,
    vault.address,
    seedAmount,
    seedNonce,
  );
  const seedAuthwit = await SetPublicAuthwitContractInteraction.create(
    wallet,
    admin.address,
    { caller: vault.address, action: seedPull },
    true,
  );
  await seedAuthwit.send();
  await vault.methods
    .deposit_public_to_public(admin.address, admin.address, seedAmount, seedNonce)
    .send({ from: admin.address });

  // StorageProof: borrower's Morpho loan-position proof. No constructor args; no wiring to the pool —
  // it just recursively verifies the client storage proof + runs the public account proof.
  const { contract: storageProof } = await StorageProofContract.deploy(wallet).send({ from });

  saveCachedAddresses({
    token: token.address.toString(),
    shares: shares.address.toString(),
    vault: vault.address.toString(),
    lending: lending.address.toString(),
    reputation: reputation.address.toString(),
    creditAgency: creditAgency.address.toString(),
    storageProof: storageProof.address.toString(),
  });

  return { wallet, accounts, token, shares, vault, lending, reputation, creditAgency, storageProof };
}

/* Memoise so a remount / React StrictMode double-invoke doesn't boot twice. */
let bootPromise: Promise<AztecEnv> | null = null;

/** The single entry point the app uses. Boots once; subsequent calls reuse it. */
export function getAztecEnv(): Promise<AztecEnv> {
  return (bootPromise ??= bootstrapAztec());
}
