import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { T, F } from '@/tokens';
import { Chrome, GhostBtn, Solid, Stepper, StepFooter } from '@/components';
import { PROOF_ROWS } from '@/data/fixtures';
import { useApplicationState } from '@/state/ApplicationState';

export function O3GenerateProofs() {
  const nav = useNavigate();
  const { pickedOptional } = useApplicationState();

  /* Identity is always proven; optional rows follow whatever was picked on O2,
   * rendered in their canonical SOURCES order. */
  const rows = useMemo(() => {
    const keep = new Set(['identity', ...pickedOptional]);
    return PROOF_ROWS.filter((r) => keep.has(r.key));
  }, [pickedOptional]);

  const done = rows.filter((r) => r.status === 'ready').length;
  return (
    <Chrome tab="UNRUGD — generate proofs" url="unrugd.xyz/apply/proofs" navActive="borrow">
      <Stepper active={2} />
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
            Generate the proofs.
          </h2>
          <p style={{ fontFamily: F.text, fontSize: 14, color: T.stone, lineHeight: 1.5, margin: 0 }}>
            For each source you picked, UNRUGD produces a private proof on this device. Nothing leaves your machine
            until you sign the loan.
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
            {done} of {rows.length} ready · ≈2 min remaining
          </p>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column' }}>
          {rows.map((r) => (
            <div
              key={r.name}
              style={{
                display: 'grid',
                gridTemplateColumns: '170px 1fr 200px 96px',
                alignItems: 'center',
                gap: 16,
                padding: '13px 12px',
                borderBottom: `1px solid ${T.ruleSoft}`,
                background: r.status === 'ready' ? T.statusBg : 'transparent',
              }}
            >
              <span style={{ fontFamily: F.sans, fontSize: 14, fontWeight: 500, color: T.text }}>{r.name}</span>
              <span style={{ fontFamily: F.mono, fontSize: 11, color: T.stone, letterSpacing: '0.04em' }}>
                via {r.via}
              </span>
              <span style={{ fontFamily: F.mono, fontSize: 11, color: T.stone }}>
                {r.status === 'running' ? (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                    <span
                      style={{
                        display: 'inline-block',
                        width: 60,
                        height: 4,
                        background: T.cardBg,
                        border: `1px solid ${T.rule}`,
                        position: 'relative',
                      }}
                    >
                      <span style={{ position: 'absolute', inset: 0, width: '73%', background: T.text }} />
                    </span>
                    {r.detail}
                  </span>
                ) : (
                  r.detail
                )}
              </span>
              <span style={{ display: 'flex', justifyContent: 'flex-end' }}>
                {r.status === 'ready' && (
                  <span
                    style={{
                      fontFamily: F.mono,
                      fontSize: 10,
                      letterSpacing: '0.08em',
                      textTransform: 'uppercase',
                      color: T.accent,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                    }}
                  >
                    <Solid size={6} color={T.accent} /> ready
                  </span>
                )}
                {r.status === 'running' && (
                  <span
                    style={{
                      fontFamily: F.mono,
                      fontSize: 10,
                      color: T.stone,
                      letterSpacing: '0.06em',
                      textTransform: 'uppercase',
                    }}
                  >
                    computing
                  </span>
                )}
                {r.status === 'upload' && <GhostBtn style={{ padding: '6px 12px', fontSize: 11 }}>Upload</GhostBtn>}
                {r.status === 'waiting' && <GhostBtn style={{ padding: '6px 12px', fontSize: 11 }}>Remind</GhostBtn>}
              </span>
            </div>
          ))}
          <div
            style={{
              marginTop: 14,
              border: `1px dashed ${T.rule}`,
              padding: '16px 20px',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              fontFamily: F.mono,
              fontSize: 11,
              color: T.stone,
              letterSpacing: '0.04em',
            }}
          >
            <span>Drop PDFs or images here to fulfil any "upload" row — proven locally, never uploaded.</span>
            <GhostBtn style={{ padding: '6px 12px', fontSize: 11 }}>Browse files</GhostBtn>
          </div>
        </div>
      </div>
      <StepFooter
        status="Quote so far $18,400 · 7.4% APR · raises as more proofs land"
        primary="Continue when ready"
        onPrimary={() => nav('/apply/result')}
        onSecondary={() => nav('/apply/sources')}
      />
    </Chrome>
  );
}
