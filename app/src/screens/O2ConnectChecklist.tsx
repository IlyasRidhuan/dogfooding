import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { T, F } from '@/tokens';
import { Chrome, Solid, Stepper, StepFooter } from '@/components';
import { IDENTITY_WEIGHT, MAX_WEIGHTS, SOURCES } from '@/data/sources';
import { creditLimitForScore, scoreFromWeights } from '@/data/creditScore';
import { useApplicationState } from '@/state/ApplicationState';

export function O2ConnectChecklist() {
  const nav = useNavigate();
  const required = SOURCES.find((s) => s.key === 'identity')!;
  const optional = SOURCES.filter((s) => s.key !== 'identity').slice(0, 7);

  const { pickedOptional: picked, togglePicked: toggle } = useApplicationState();

  const pickedWeight = useMemo(
    () => optional.filter((s) => picked.has(s.key)).reduce((sum, s) => sum + s.weight, 0),
    [picked, optional]
  );
  // Same weights -> score -> limit pipeline the rest of the flow uses (O3 records the score, the
  // contract derives the limit), so the estimate here equals what O4 actually reveals.
  const estLimit = creditLimitForScore(scoreFromWeights(IDENTITY_WEIGHT + pickedWeight, MAX_WEIGHTS));

  return (
    <Chrome tab="UNRUGD — pick your sources" url="unrugd.xyz/apply/sources" navActive="borrow">
      <Stepper active={1} />
      <div
        style={{
          flex: 1,
          padding: '32px 48px 80px',
          display: 'grid',
          gridTemplateColumns: '280px 1fr',
          gap: 56,
          position: 'relative',
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <h2
            style={{
              fontFamily: F.serif,
              fontWeight: 300,
              fontSize: 40,
              lineHeight: 0.95,
              letterSpacing: '-0.03em',
              margin: 0,
              color: T.text,
            }}
          >
            Pick what you'd like us to consider.
          </h2>
          <p style={{ fontFamily: F.text, fontSize: 14, color: T.stone, lineHeight: 1.5, margin: 0 }}>
            Each source is a private proof. We never see the raw data, only that the claim is true.
          </p>
          <p
            style={{
              fontFamily: F.mono,
              fontSize: 11,
              color: T.stone,
              lineHeight: 1.6,
              margin: 0,
              letterSpacing: '0.04em',
            }}
          >
            Identity is required. Everything else is optional and raises your limit.
          </p>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
          <div
            style={{
              gridColumn: 'span 2',
              border: `1px solid ${T.text}`,
              background: T.btnBg,
              color: T.btnFg,
              padding: '16px 18px',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <span style={{ fontFamily: F.sans, fontSize: 14, fontWeight: 500 }}>{required.name}</span>
                <span
                  style={{
                    fontFamily: F.mono,
                    fontSize: 10,
                    letterSpacing: '0.10em',
                    textTransform: 'uppercase',
                    color: T.accent,
                  }}
                >
                  required
                </span>
              </span>
              <Solid size={11} color={T.accent} />
            </div>
            <span style={{ fontFamily: F.text, fontSize: 12, color: T.btnFg, opacity: 0.8, lineHeight: 1.4 }}>
              {required.desc} One real person, one UNRUGD account.
            </span>
          </div>

          {optional.map((s) => {
            const on = picked.has(s.key);
            return (
              <button
                key={s.key}
                type="button"
                onClick={() => toggle(s.key)}
                aria-pressed={on}
                style={{
                  textAlign: 'left',
                  cursor: 'pointer',
                  border: `1px solid ${on ? T.text : T.rule}`,
                  padding: '14px 16px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                  background: on ? T.statusBg : T.cardBg,
                  font: 'inherit',
                  color: 'inherit',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', width: '100%' }}>
                  <span style={{ fontFamily: F.sans, fontSize: 13, fontWeight: 500, color: T.text }}>
                    {s.name}
                  </span>
                  <Solid size={10} color={T.text} hollow={!on} />
                </div>
                <span style={{ fontFamily: F.text, fontSize: 11, color: T.stone, lineHeight: 1.4 }}>{s.desc}</span>
                <span
                  style={{
                    fontFamily: F.mono,
                    fontSize: 10,
                    color: on ? T.statusFg : T.stone,
                    letterSpacing: '0.06em',
                    marginTop: 2,
                  }}
                >
                  +{s.weight} pts to limit
                </span>
              </button>
            );
          })}
        </div>
      </div>
      <StepFooter
        status={`${picked.size} of ${optional.length} picked · est. limit $${estLimit.toLocaleString()} · identity locked`}
        primary="Generate proofs"
        onPrimary={() => nav('/apply/proofs')}
        onSecondary={() => nav('/')}
      />
    </Chrome>
  );
}
