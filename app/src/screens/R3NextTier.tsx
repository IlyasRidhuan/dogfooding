import { useEffect, useState } from 'react';
import { T, F } from '@/tokens';
import { SectionOpener, Solid } from '@/components';
import { REPUTATION } from '@/data/fixtures';
import { fetchCreditLimit } from '@/data/loans';
import { useAztec } from '@/aztec/AztecProvider';

const VIZ_W = 460;
const VIZ_H = 560;

const SCORE_MIN = 300;
const SCORE_MAX = 850;

/* R3 · Next tier — what you unlock at the next reputation score. */
export function R3NextTier() {
  const r = REPUTATION;
  const { accounts, lending } = useAztec();

  // "Today's limit" is the borrower's on-chain credit limit (CreditLineNote.limit), not a fixture.
  // Falls back to the fixture value until it loads (or if no credit line is open yet).
  const [onChainLimit, setOnChainLimit] = useState<number | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetchCreditLimit(lending, accounts.borrower.address)
      .then((lim) => {
        if (!cancelled && lim > 0) setOnChainLimit(lim);
      })
      .catch(() => {
        /* keep the fixture fallback */
      });
    return () => {
      cancelled = true;
    };
  }, [lending, accounts]);
  const currentLimit = onChainLimit ?? r.currentLimit;

  const pointsToGo = Math.max(0, r.nextTierThreshold - r.score);
  const limitDelta = r.nextTierLimit - currentLimit;
  const rateDelta = r.currentBestRate - r.nextTierRate;

  const pctNow = clamp01((r.score - SCORE_MIN) / (SCORE_MAX - SCORE_MIN));
  const pctNext = clamp01((r.nextTierThreshold - SCORE_MIN) / (SCORE_MAX - SCORE_MIN));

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
      <SectionOpener label="Next tier" />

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
          at score {r.nextTierThreshold} you can borrow up to
        </div>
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
          ${r.nextTierLimit.toLocaleString()}
        </div>
        <div
          style={{
            fontFamily: F.mono,
            fontSize: 11,
            color: T.accent,
            letterSpacing: '0.04em',
            marginTop: 6,
          }}
        >
          ↑ ${limitDelta.toLocaleString()} from today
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
          {/* path-to-next, faint */}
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
          {/* next-tier marker */}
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
          <span>{SCORE_MIN}</span>
          <span>{SCORE_MAX}</span>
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
            <strong style={{ fontWeight: 500 }}>{r.score}</strong> · you are here
          </span>
          <span style={{ color: T.stone }}>
            {pointsToGo} points to <strong style={{ fontWeight: 500, color: T.text }}>{r.nextTierThreshold}</strong>
          </span>
        </div>
      </div>

      <div style={{ height: 1, background: T.rule, margin: '4px 0' }} />

      {/* Side-by-side current vs next. */}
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
            ${currentLimit.toLocaleString()}
          </span>
          <span style={{ fontFamily: F.mono, fontSize: 11, color: T.stone, letterSpacing: '0.04em' }}>
            best rate {r.currentBestRate}%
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
            at {r.nextTierThreshold}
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
            ${r.nextTierLimit.toLocaleString()}
          </span>
          <span style={{ fontFamily: F.mono, fontSize: 11, color: T.accent, letterSpacing: '0.04em' }}>
            best rate {r.nextTierRate}% · ↓ {rateDelta.toFixed(1)}%
          </span>
        </div>
      </div>

    </div>
  );
}

function clamp01(x: number) {
  return Math.max(0, Math.min(1, x));
}
