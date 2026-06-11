import { EmbeddedWallet } from "@aztec/wallets/embedded";
import { getInitialTestAccountsData } from "@aztec/accounts/testing";

// Connection Info
const nodeUrl = process.env.AZTEC_NODE_URL ?? "http://localhost:8080";
const wallet = await EmbeddedWallet.create(nodeUrl, { ephemeral: true });

// Test contract
const [alice, bob, admin] = await getInitialTestAccountsData();
await wallet.createSchnorrAccount(alice.secret, alice.salt);
await wallet.createSchnorrAccount(bob.secret, bob.salt);
await wallet.createSchnorrAccount(admin.secret, admin.salt);


// Deployment
// 1) Need to deploy the USDT contract
// 2) Deploy the AIP-4626 vault contract
// 3) Deploy the lending contract

import {TokenContract} from './artifacts/Token';
import { LendingContract } from "./artifacts/Lending";
import { VaultContract } from "./artifacts/Vault";
import { ReputationContract } from "./artifacts/Reputation";
import { CreditAgencyContract } from "./artifacts/CreditAgency";


const adminAddress = admin.address;
// Deploy USDT
const { contract: token } = await TokenContract.deploy(
    wallet,
    "USD StableCoin",
    "USDT",
    18,
    1000000n*10n**18n,
    adminAddress,
).send({from: adminAddress});
console.log("USDT deployed to: ", token.address);

// Deploy Vault
const { contract: vault } = await VaultContract.deploy(
    wallet,
    token.address,
    1,
).send({from: adminAddress});
console.log("Vault deployed to: ", vault.address);

// Deploy Reputation, then the Credit Agency connected to it.
const { contract: reputation } = await ReputationContract.deploy(
    wallet,
    adminAddress,
).send({from: adminAddress});
console.log("Reputation deployed to: ", reputation.address);

const { contract: creditAgency } = await CreditAgencyContract.deploy(
    wallet,
    adminAddress,
    reputation.address,
).send({from: adminAddress});
console.log("Credit Agency deployed to: ", creditAgency.address);

// Deploy Lending (connected to the credit agency, not reputation directly).
const { contract: lending } = await LendingContract.deploy(
    wallet,
    vault.address,
    creditAgency.address,
).send({from: adminAddress});
console.log("Lending deployed to: ", lending.address);


// Connect Vault <> Lending Contract
await vault.methods.set_lending_contract(lending.address).send({from: adminAddress});
console.log("Lending Contract Set");