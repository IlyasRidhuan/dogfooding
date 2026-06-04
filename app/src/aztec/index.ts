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
import { AZTEC_NODE_URL } from './config';

type TestAccount = Awaited<ReturnType<typeof getInitialTestAccountsData>>[number];

export interface AztecEnv {
  wallet: EmbeddedWallet;
  // Preset sandbox test accounts. admin deploys; lender/borrower are the personas.
  accounts: { lender: TestAccount; borrower: TestAccount; admin: TestAccount };
  token: TokenContract;
  shares: TokenContract;
  vault: VaultContract;
  lending: LendingContract;
}

const ADDRESS_CACHE_KEY = 'unrugd.addresses.v1';

interface CachedAddresses {
  token: string;
  shares: string;
  vault: string;
  lending: string;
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
  // Register the preset accounts. Idempotent across reloads: if the persisted
  // wallet already has them, createSchnorrAccount throws and we ignore it.
  for (const acct of [lender, borrower, admin]) {
    try {
      await wallet.createSchnorrAccount(acct.secret, acct.salt);
    } catch {
      /* already registered in the persisted wallet DB */
    }
  }

  const from = admin.address;
  const accounts = { lender, borrower, admin };

  // 1) Reconnect to previously deployed contracts and skip the deploy entirely.
  const cached = loadCachedAddresses();
  if (cached) {
    try {
      const token = TokenContract.at(AztecAddress.fromString(cached.token), wallet);
      const shares = TokenContract.at(AztecAddress.fromString(cached.shares), wallet);
      const vault = VaultContract.at(AztecAddress.fromString(cached.vault), wallet);
      const lending = LendingContract.at(AztecAddress.fromString(cached.lending), wallet);
      // Validity probe — a cheap public view. Throws if the sandbox restarted
      // and these contracts no longer exist, in which case we redeploy.
      await vault.methods.asset().simulate({ from });
      return { wallet, accounts, token, shares, vault, lending };
    } catch {
      clearCachedAddresses();
    }
  }

  // 2) Fresh deploy.
  // USDT, initial supply minted to the lender so they can fund the vault.
  const { contract: token } = await TokenContract.deploy(
    wallet,
    'USD StableCoin',
    'USDT',
    18,
    1_000_000n * 10n ** 18n,
    lender.address,
  ).send({ from });

  // AIP-4626 vault over USDT.
  const { contract: vault } = await VaultContract.deploy(wallet, token.address, 1).send({ from });

  // Shares token, minted/burned by the vault; must be set on the vault before deposits.
  const { contract: shares } = await TokenContract.deployWithOpts(
    { method: 'constructor_with_minter', wallet },
    'UNRUGD Pool Shares',
    'unrugdLP',
    18,
    vault.address, // minter = vault
  ).send({ from });
  await vault.methods.set_shares_token(shares.address).send({ from });

  // Lending contract, pointed at the vault.
  const { contract: lending } = await LendingContract.deploy(wallet, vault.address).send({ from });
  await vault.methods.set_lending_contract(lending.address).send({ from });

  saveCachedAddresses({
    token: token.address.toString(),
    shares: shares.address.toString(),
    vault: vault.address.toString(),
    lending: lending.address.toString(),
  });

  return { wallet, accounts, token, shares, vault, lending };
}

/* Memoise so a remount / React StrictMode double-invoke doesn't boot twice. */
let bootPromise: Promise<AztecEnv> | null = null;

/** The single entry point the app uses. Boots once; subsequent calls reuse it. */
export function getAztecEnv(): Promise<AztecEnv> {
  return (bootPromise ??= bootstrapAztec());
}
