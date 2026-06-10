// Standalone extractor for a Plaid /auth-style response (accounts[] with balances + owners).
//
// Pulls, for each personal credit account (type == "credit", holder_category != "business" --
// note: a personal account may omit holder_category entirely, so we exclude business rather
// than require "personal"):
//   - balances.limit
//   - owners[].names  (flattened)
//
// Source of the JSON (in priority order):
//   node extract.ts <file>     read that file
//   node extract.ts -          read stdin   (e.g. pipe the live POST body)
//   node extract.ts            default: ../../../sample_out.json
//
// Runs directly on Node >=23.6 (native type stripping, no build step). This is intentionally
// separate from tls_attestor.ts (no TLS, no signing) so it can be tested against the committed
// sample before wiring it into the attestor flow.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

interface Balances {
  limit: number | null;
}
interface Owner {
  names?: string[];
}
interface Account {
  account_id: string;
  name: string;
  type: string;
  holder_category?: string;
  balances?: Balances;
  owners?: Owner[];
}
interface PlaidResponse {
  accounts?: Account[];
}
interface CreditAccount {
  account_id: string;
  name: string;
  limit: number | null;
  owner_names: string[];
}

const arg: string | undefined = process.argv[2];
let raw: string;
if (arg === '-') {
  raw = readFileSync(0, 'utf8'); // stdin
} else if (arg) {
  raw = readFileSync(arg, 'utf8');
} else {
  raw = readFileSync(fileURLToPath(new URL('../../../sample_out.json', import.meta.url)), 'utf8');
}

const json = JSON.parse(raw) as PlaidResponse;
const accounts: Account[] = Array.isArray(json.accounts) ? json.accounts : [];

const credit: CreditAccount[] = accounts
  .filter((a) => a.type === 'credit' && a.holder_category !== 'business')
  .map((a) => ({
    account_id: a.account_id,
    name: a.name,
    limit: a.balances?.limit ?? null,
    owner_names: (a.owners ?? []).flatMap((o) => o.names ?? []),
  }));

if (credit.length === 0) throw new Error('no personal account with type "credit" found');

console.log(`found ${credit.length} credit account(s):`);
console.log(JSON.stringify(credit, null, 2));
