import type { ProofSource } from './types';

/* The 10 reputation sources. Identity is required; the rest raise the limit. */
export const SOURCES: ProofSource[] = [
  { key: 'identity', name: 'Identity',          desc: 'zkPassport proof of personhood.',         weight: 5 },
  { key: 'credit',   name: 'Credit bureau',     desc: 'Credit score documents',  weight: 7 },
  { key: 'income',   name: 'Income',            desc: 'Payroll or bank-verified deposits.',                   weight: 6 },
  { key: 'bank',     name: 'Bank link',         desc: 'Balances and cashflow over 24 months.',                weight: 5 },
  { key: 'onchain',  name: 'On-chain history',  desc: 'Wallet age, repayment, protocol use.',                 weight: 5 },
  { key: 'dao',      name: 'DAO membership',    desc: 'Governance participation and tenure.',                 weight: 4 },
  { key: 'vouches',  name: 'Social vouches',    desc: 'Co-signs from borrowers in good standing.',            weight: 6 },
  { key: 'github',   name: 'Developer history', desc: 'Commits, downloads, audit credits.',                   weight: 4 },
  { key: 'edu',      name: 'Education',         desc: 'Diplomas, certifications, licenses.',                  weight: 4 },
  { key: 'tax',      name: 'Tax filings',       desc: 'IRS transcript, most recent return.',                  weight: 5 },
];
