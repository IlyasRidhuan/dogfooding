import { useMemo } from 'react';
import { T, F } from '@/tokens';
import { SectionOpener } from '@/components';
import { contributingSources, MAX_WEIGHTS } from '@/data/sources';
import { MIN_LIMIT, creditLimitForScore, scoreFromWeights } from '@/data/creditScore';
import { displayScore } from '@/data/reputation';
import { useApplicationState } from '@/state/ApplicationState';
import { useReputationSummary } from '@/aztec/useReputationSummary';

const VIZ_W = 460;
const VIZ_H = 560;

const fill = (i: number): string =>
  [T.text, T.accent, T.stone, T.accent2, T.stoneSoft, T.text, T.rule][i % 7] ?? T.text;

/* R2 · Limit composition — the credit limit the borrower's CURRENT standing earns, attributed
 * across the contributing sources in proportion to their weights (plus the base floor every
 * borrower gets). Derived from the NET score (recorded score minus strikes) through the SAME linear
 * mapping the contract uses, so a default visibly shrinks the approved limit. */
export function R2Portfolio() {
  const { pickedOptional } = useApplicationState();
  const { data: summary } = useReputationSummary();

  // Identity + whatever was picked on O2 (the same set the score was derived from).
  const contributing = useMemo(() => contributingSources(pickedOptional), [pickedOptional]);
  const sumWeights = contributing.reduce((sum, s) => sum + s.weight, 0);

  // The limit is derived from the net score (strikes already subtracted by displayScore) via
  // creditLimitForScore -- the same mapping the lending contract enforces. With no strikes this
  // equals the on-chain CreditLineNote.limit (the line was opened at that score); a default drops
  // the score and therefore this composition. Before anything is on-chain, displayScore's fallback
  // is the weight-derived estimate (the figure O4 offers); the old $24,800 fixture (over the
  // $20,000 cap) is never shown.
  const netScore = displayScore(summary, scoreFromWeights(sumWeights, MAX_WEIGHTS));
  const limit = creditLimitForScore(netScore);

  // Weight-proportional attribution over the band above the MIN_LIMIT floor: pct_i = w_i / sum(w),
  // dollars_i = pct_i * (limit - MIN_LIMIT); plus a "Base" segment for the floor itself.
  const band = Math.max(0, limit - MIN_LIMIT);
  const segments = useMemo(
    () => [
      { key: 'base', name: 'Base', dollars: Math.min(limit, MIN_LIMIT) },
      ...contributing.map((s) => ({
        key: s.key,
        name: s.name,
        dollars: Math.round((s.weight / sumWeights) * band),
      })),
    ],
    [contributing, sumWeights, band, limit],
  );

  return (
    <div
      style={{
        width: VIZ_W,
        height: VIZ_H,
        background: T.bg,
        padding: 28,
        fontFamily: F.sans,
        color: T.text,
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
        position: 'relative',
        boxSizing: 'border-box',
      }}
    >
      <SectionOpener label="Approved limit composition" />
      <div
        style={{
          fontFamily: F.serif,
          fontSize: 60,
          fontWeight: 300,
          letterSpacing: '-0.04em',
          lineHeight: 0.9,
          color: T.text,
        }}
      >
        ${limit.toLocaleString()}
      </div>
      <div style={{ display: 'flex', height: 26, border: `1px solid ${T.text}`, marginTop: 6 }}>
        {segments.map((s, i) => (
          <div
            key={s.key}
            style={{
              width: `${(s.dollars / limit) * 100}%`,
              background: fill(i),
              borderRight: i < segments.length - 1 ? `1px solid ${T.bg}` : 'none',
            }}
          />
        ))}
      </div>
      <div style={{ fontFamily: F.mono, fontSize: 10, color: T.stoneSoft, letterSpacing: '0.06em' }}>
        estimated attribution
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', marginTop: 4 }}>
        {segments.map((s, i) => (
          <div
            key={s.key}
            style={{
              display: 'grid',
              gridTemplateColumns: '14px 1fr 64px 40px',
              alignItems: 'center',
              gap: 10,
              padding: '7px 0',
              borderBottom: `1px solid ${T.ruleSoft}`,
            }}
          >
            <span style={{ width: 11, height: 11, background: fill(i), border: `1px solid ${T.text}` }} />
            <span style={{ fontFamily: F.text, fontSize: 12, color: T.text }}>{s.name}</span>
            <span style={{ fontFamily: F.mono, fontSize: 11, color: T.stone, textAlign: 'right' }}>
              ${s.dollars.toLocaleString()}
            </span>
            <span style={{ fontFamily: F.mono, fontSize: 11, color: T.stone, textAlign: 'right' }}>
              {Math.round((s.dollars / limit) * 100)}%
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
