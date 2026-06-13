import { useMemo } from 'react';
import { T, F } from '@/tokens';
import { SectionOpener, Skeleton } from '@/components';
import { contributingSources, IDENTITY_WEIGHT, MAX_WEIGHTS } from '@/data/sources';
import { MIN_SCORE, MAX_SCORE, scoreFromWeights } from '@/data/creditScore';
import { REPUTATION } from '@/data/fixtures';
import { displayScore } from '@/data/reputation';
import { isFirstLoad } from '@/data/resourceCache';
import { useApplicationState } from '@/state/ApplicationState';
import { useReputationSummary } from '@/aztec/useReputationSummary';

const VIZ_W = 460;
const VIZ_H = 560;

/* R1 · Score — the on-chain recorded score plus the contributing sources behind it. */
export function R1BarsScore() {
  const { pickedOptional } = useApplicationState();
  const rep = useReputationSummary();
  const summary = rep.data;
  // First load (nothing cached yet): show a skeleton for the score figure rather than flashing the
  // fixture. On revisit the cached summary is already present, so this is false and the real score
  // renders instantly.
  const loadingScore = isFirstLoad(rep);

  // Identity + whatever was picked on O2 (the same set O4 scored), in canonical order.
  const contributing = useMemo(() => contributingSources(pickedOptional), [pickedOptional]);
  const maxContributingWeight = Math.max(...contributing.map((s) => s.weight));

  // Headline score: the agency's recorded score note(s), else the band inverted from the on-chain
  // credit limit (no score note yet). While loading, the fixture; once loaded with nothing on-chain,
  // the weight-derived estimate (the same figure O4 offers).
  const weightScore = scoreFromWeights(
    contributing.reduce((sum, s) => sum + s.weight, 0),
    MAX_WEIGHTS,
  );
  const score = displayScore(summary, summary ? weightScore : REPUTATION.score);
  // How far the picked sources lifted the score above the identity-only floor.
  const sinceIdentityOnly = Math.max(0, score - scoreFromWeights(IDENTITY_WEIGHT, MAX_WEIGHTS));
  // Strikes (defaults) are private to the borrower -- only their own PXE can see them. The score
  // above is already net of these; surface the deduction so the drop isn't unexplained.
  const strikeTotal = summary?.strikeTotal ?? 0;
  const strikeCount = summary?.strikeCount ?? 0;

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
        gap: 14,
        position: 'relative',
        boxSizing: 'border-box',
      }}
    >
      <SectionOpener label="Your UNRUGD score" />
      {loadingScore ? (
        <Skeleton width={260} height={102} style={{ margin: '4px 0' }} />
      ) : (
        <div
          style={{
            fontFamily: F.serif,
            fontSize: 120,
            fontWeight: 300,
            letterSpacing: '-0.05em',
            lineHeight: 0.85,
            color: T.text,
          }}
        >
          {score}
        </div>
      )}
      <div style={{ fontFamily: F.mono, fontSize: 11, color: T.stone, letterSpacing: '0.04em' }}>
        {loadingScore ? (
          <Skeleton width={220} height={11} />
        ) : (
          <>+{sinceIdentityOnly} since identity-only · {MIN_SCORE} — {MAX_SCORE} range</>
        )}
      </div>
      <div style={{ height: 1, background: T.rule, margin: '4px 0' }} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {contributing.map((s) => (
          <div
            key={s.key}
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 100px 26px',
              alignItems: 'center',
              gap: 10,
            }}
          >
            <span style={{ fontFamily: F.text, fontSize: 12, color: T.text }}>{s.name}</span>
            <div
              style={{
                height: 6,
                background: T.cardBg,
                border: `1px solid ${T.rule}`,
                position: 'relative',
              }}
            >
              <div
                style={{
                  position: 'absolute',
                  inset: 0,
                  width: `${(s.weight / maxContributingWeight) * 100}%`,
                  background: T.accent,
                }}
              />
            </div>
            <span style={{ fontFamily: F.mono, fontSize: 11, color: T.stone, textAlign: 'right' }}>+{s.weight}</span>
          </div>
        ))}
        {/* Defaults: a real negative entry in the breakdown (private to the borrower), not just a
            caption. Each strike is STRIKE_VALUE (100 pts); the bar is drawn from the right in red. */}
        {strikeCount > 0 && (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 100px 26px',
              alignItems: 'center',
              gap: 10,
            }}
          >
            <span style={{ fontFamily: F.text, fontSize: 12, color: '#b3403a' }}>
              Defaults{strikeCount > 1 ? ` (${strikeCount})` : ''}
            </span>
            <div
              style={{
                height: 6,
                background: T.cardBg,
                border: `1px solid ${T.rule}`,
                position: 'relative',
              }}
            >
              <div
                style={{
                  position: 'absolute',
                  top: 0,
                  bottom: 0,
                  right: 0,
                  width: `${Math.min(100, (strikeTotal / MAX_SCORE) * 100)}%`,
                  background: '#b3403a',
                }}
              />
            </div>
            <span style={{ fontFamily: F.mono, fontSize: 11, color: '#b3403a', textAlign: 'right' }}>
              −{strikeTotal}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
