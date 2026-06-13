import { useMemo } from 'react';
import { T, F } from '@/tokens';
import { SectionOpener, Solid, Skeleton } from '@/components';
import { contributingSources, MAX_WEIGHTS } from '@/data/sources';
import { MIN_SCORE, MAX_SCORE, creditLimitForScore, scoreFromWeights } from '@/data/creditScore';
import { REPUTATION } from '@/data/fixtures';
import { displayScore } from '@/data/reputation';
import { isFirstLoad } from '@/data/resourceCache';
import { UNRUGD_RATE } from '@/data/quote';
import { useApplicationState } from '@/state/ApplicationState';
import { useReputationSummary } from '@/aztec/useReputationSummary';

const VIZ_W = 460;
const VIZ_H = 560;

// How far ahead the "next milestone" looks on the score curve. There are no tiers — the contract
// maps score to limit linearly (credit_limit_for_score) — so this panel just shows the real curve
// 50 points up.
const SCORE_STEP = 50;

/* R3 · Next 50 points — what the real linear score-to-limit curve unlocks 50 points up. */
export function R3NextTier() {
  const { pickedOptional } = useApplicationState();
  const rep = useReputationSummary();
  const summary = rep.data;
  // First load (nothing cached): skeleton the score-derived figures instead of flashing the fixture.
  const loading = isFirstLoad(rep);

  // Same score source as R1: recorded score note(s), else inverted from the on-chain limit; fixture
  // while loading, weight-derived estimate when nothing is on-chain yet.
  const contributing = useMemo(() => contributingSources(pickedOptional), [pickedOptional]);
  const weightScore = scoreFromWeights(
    contributing.reduce((sum, s) => sum + s.weight, 0),
    MAX_WEIGHTS,
  );
  const score = displayScore(summary, summary ? weightScore : REPUTATION.score);

  // "Today's limit" is the borrower's on-chain credit limit (CreditLineNote.limit); if no line is
  // open yet, the limit the contract's curve would grant the displayed score.
  const currentLimit =
    summary && summary.limit > 0 ? summary.limit : creditLimitForScore(score);

  // The milestone: +50 points (clamped to the score ceiling) through the SAME linear mapping the
  // contract enforces, so the delta is real.
  const targetScore = Math.min(MAX_SCORE, score + SCORE_STEP);
  const targetLimit = creditLimitForScore(targetScore);
  const pointsToGo = targetScore - score;
  const limitDelta = Math.max(0, targetLimit - currentLimit);

  const pctNow = clamp01((score - MIN_SCORE) / (MAX_SCORE - MIN_SCORE));
  const pctNext = clamp01((targetScore - MIN_SCORE) / (MAX_SCORE - MIN_SCORE));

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
      <SectionOpener label="Next 50 points" />

      <div>
        <div
          style={{
            fontFamily: F.mono,
            fontSize: 10,
            color: T.stone,
            letterSpacing: '0.10em',
            textTransform: 'uppercase',
            marginBottom: 4,
          }}
        >
          at score {loading ? '—' : targetScore} you can borrow up to
        </div>
        {loading ? (
          <Skeleton width={300} height={62} style={{ margin: '2px 0' }} />
        ) : (
          <div
            style={{
              fontFamily: F.serif,
              fontWeight: 300,
              fontSize: 72,
              letterSpacing: '-0.05em',
              lineHeight: 0.9,
              color: T.text,
            }}
          >
            ${targetLimit.toLocaleString()}
          </div>
        )}
        <div
          style={{
            fontFamily: F.mono,
            fontSize: 11,
            color: T.accent,
            letterSpacing: '0.04em',
            marginTop: 6,
          }}
        >
          {loading ? <Skeleton width={160} height={11} /> : <>↑ ${limitDelta.toLocaleString()} from today</>}
        </div>
      </div>

      <div style={{ height: 1, background: T.rule, margin: '4px 0' }} />

      {/* Score path: hairline 300 → 850 with current and target marked. */}
      <div>
        <div
          style={{
            position: 'relative',
            height: 6,
            background: T.cardBg,
            border: `1px solid ${T.rule}`,
          }}
        >
          {/* progress to current score */}
          <div
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              bottom: 0,
              width: `${pctNow * 100}%`,
              background: T.text,
            }}
          />
          {/* path-to-target, faint */}
          <div
            style={{
              position: 'absolute',
              top: 0,
              left: `${pctNow * 100}%`,
              bottom: 0,
              width: `${(pctNext - pctNow) * 100}%`,
              background: T.accent,
              opacity: 0.45,
            }}
          />
          {/* current marker */}
          <span
            style={{
              position: 'absolute',
              top: -7,
              left: `calc(${pctNow * 100}% - 8px)`,
            }}
          >
            <Solid size={14} color={T.text} />
          </span>
          {/* target marker */}
          <span
            style={{
              position: 'absolute',
              top: -7,
              left: `calc(${pctNext * 100}% - 8px)`,
            }}
          >
            <Solid size={14} color={T.accent} hollow />
          </span>
        </div>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            marginTop: 10,
            fontFamily: F.mono,
            fontSize: 10,
            color: T.stoneSoft,
            letterSpacing: '0.06em',
          }}
        >
          <span>{MIN_SCORE}</span>
          <span>{MAX_SCORE}</span>
        </div>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            marginTop: 14,
            fontFamily: F.text,
            fontSize: 12,
            color: T.text,
          }}
        >
          <span>
            <strong style={{ fontWeight: 500 }}>{loading ? '—' : score}</strong> · you are here
          </span>
          <span style={{ color: T.stone }}>
            {loading ? '—' : pointsToGo} points to{' '}
            <strong style={{ fontWeight: 500, color: T.text }}>{loading ? '—' : targetScore}</strong>
          </span>
        </div>
      </div>

      <div style={{ height: 1, background: T.rule, margin: '4px 0' }} />

      {/* Side-by-side today vs at the milestone. One flat product rate — only the limit moves. */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span
            style={{
              fontFamily: F.mono,
              fontSize: 10,
              color: T.stone,
              letterSpacing: '0.10em',
              textTransform: 'uppercase',
            }}
          >
            today
          </span>
          <span
            style={{
              fontFamily: F.serif,
              fontWeight: 300,
              fontSize: 28,
              letterSpacing: '-0.03em',
              color: T.text,
              lineHeight: 1,
            }}
          >
            {loading ? <Skeleton width={90} height={26} /> : `$${currentLimit.toLocaleString()}`}
          </span>
          <span style={{ fontFamily: F.mono, fontSize: 11, color: T.stone, letterSpacing: '0.04em' }}>
            flat rate {UNRUGD_RATE}%
          </span>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span
            style={{
              fontFamily: F.mono,
              fontSize: 10,
              color: T.accent,
              letterSpacing: '0.10em',
              textTransform: 'uppercase',
            }}
          >
            at {targetScore}
          </span>
          <span
            style={{
              fontFamily: F.serif,
              fontWeight: 300,
              fontSize: 28,
              letterSpacing: '-0.03em',
              color: T.accent,
              lineHeight: 1,
            }}
          >
            {loading ? <Skeleton width={90} height={26} /> : `$${targetLimit.toLocaleString()}`}
          </span>
          <span style={{ fontFamily: F.mono, fontSize: 11, color: T.accent, letterSpacing: '0.04em' }}>
            same flat rate
          </span>
        </div>
      </div>

    </div>
  );
}

function clamp01(x: number) {
  return Math.max(0, Math.min(1, x));
}
