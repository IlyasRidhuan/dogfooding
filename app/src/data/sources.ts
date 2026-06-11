import type { ProofSource } from './types';

/* The 9 reputation sources. Identity is required; the rest raise the limit. */
export const SOURCES: ProofSource[] = [
  { key: 'identity', name: 'Identity',          desc: 'zkPassport proof of personhood.',         weight: 5 },
  { key: 'bank',     name: 'Bank link',         desc: 'Cashflow and existing credit limits.',                weight: 5 },
  { key: 'credit',   name: 'Credit Score',     desc: 'Credit score documents',  weight: 7 },
  { key: 'income',   name: 'Income',            desc: 'Payroll provider deposits.',                   weight: 6 },
  { key: 'onchain',  name: 'On-chain history',  desc: 'Wallet age, repayment, protocol use.',                 weight: 5 },
  { key: 'dao',      name: 'DAO membership',    desc: 'Governance participation and tenure.',                 weight: 4 },
  { key: 'vouches',  name: 'Social vouches',    desc: 'Co-signs from borrowers in good standing.',            weight: 6 },
  { key: 'github',   name: 'Developer history', desc: 'Commits, downloads, audit credits.',                   weight: 4 },
  { key: 'tax',      name: 'Tax filings',       desc: 'Tax returns and transcripts.',                  weight: 5 },
];

/** Max attainable source weight (all sources connected) — scores scale contributing weight into the
 *  FICO band against this ceiling. */
export const MAX_WEIGHTS = SOURCES.reduce((sum, s) => sum + s.weight, 0);

/** Identity's weight — the floor every borrower starts from (identity is required). */
export const IDENTITY_WEIGHT = SOURCES.find((s) => s.key === 'identity')?.weight ?? 0;

/** Identity + whatever optional sources were picked on O2, in canonical SOURCES order. */
export function contributingSources(pickedOptional: Set<string>): ProofSource[] {
  const keep = new Set(['identity', ...pickedOptional]);
  return SOURCES.filter((s) => keep.has(s.key));
}
