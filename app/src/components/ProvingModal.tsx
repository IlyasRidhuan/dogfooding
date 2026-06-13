import { T, F } from '@/tokens';
import { Diamond } from './Diamond';
import { SectionOpener } from './SectionOpener';
import { PrimaryBtn } from './PrimaryBtn';
import { GhostBtn } from './GhostBtn';
import type {
  ProvingOperationView,
  ProvingPhase,
  ProvingStepView,
} from '@/aztec/useProvingFlow';

export interface ProvingModalProps {
  open: boolean;
  title: string;
  phase: ProvingPhase;
  operations: ProvingOperationView[];
  txHashes: string[];
  error?: string;
  totalMs?: number;
  totalL2Gas?: number;
  onClose: () => void;
}

const PULSE = '@keyframes unrugd-proving-pulse { 0%,100% { opacity: 1 } 50% { opacity: 0.3 } }';

const fmtGates = (g?: number) =>
  g == null
    ? ''
    : g >= 1e6
      ? `${(g / 1e6).toFixed(1)}M gates`
      : g >= 1e3
        ? `${Math.round(g / 1e3)}k gates`
        : `${g} gates`;

const fmtGas = (g?: number) =>
  g == null
    ? 'N/A'
    : g >= 1e6
      ? `${(g / 1e6).toFixed(2)}M`
      : g >= 1e3
        ? `${(g / 1e3).toFixed(1)}k`
        : `${g}`;

const trunc = (h: string) => (h.length > 14 ? `${h.slice(0, 8)}…${h.slice(-4)}` : h);

const fmtMs = (ms?: number) =>
  ms == null ? '' : ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${Math.round(ms)}ms`;

function StepRow({ step }: { step: ProvingStepView }) {
  const markerColor =
    step.status === 'done' ? T.accent : step.status === 'proving' ? T.text : T.stoneSoft;
  const labelColor =
    step.status === 'pending' ? T.stoneSoft : step.kind === 'kernel' ? T.stone : T.text;
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '5px 0' }}>
      <Diamond
        size={10}
        color={markerColor}
        style={
          step.status === 'proving'
            ? { animation: 'unrugd-proving-pulse 1s ease-in-out infinite' }
            : undefined
        }
      />
      <span
        style={{
          flex: 1,
          fontFamily: F.mono,
          fontSize: 11,
          letterSpacing: '0.04em',
          color: labelColor,
          textTransform: 'uppercase',
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}
      >
        {step.name}
      </span>
      {step.kind === 'kernel' && (
        <span style={{ fontFamily: F.mono, fontSize: 9, color: T.stoneSoft, letterSpacing: '0.1em' }}>
          KERNEL
        </span>
      )}
      <span style={{ fontFamily: F.mono, fontSize: 10, color: T.stoneSoft, minWidth: 64, textAlign: 'right' }}>
        {fmtGates(step.gateCount)}
      </span>
      <span
        style={{
          fontFamily: F.mono,
          fontSize: 10,
          color: step.provingMs == null ? T.stoneSoft : T.accent,
          minWidth: 46,
          textAlign: 'right',
        }}
      >
        {step.provingMs == null ? '—' : fmtMs(step.provingMs)}
      </span>
    </div>
  );
}

export function ProvingModal({ open, title, phase, operations, txHashes, error, totalMs, totalL2Gas, onClose }: ProvingModalProps) {
  if (!open) return null;

  const hasPublicGas = operations.some((op) => op.visibility === 'public');

  const footer =
    phase === 'error'
      ? error ?? 'Proof generation failed.'
      : phase === 'done'
        ? `Proven and settled privately${totalMs != null ? ` · ${fmtMs(totalMs)} total` : ''}.`
        : phase === 'simulating'
          ? 'Simulating circuits…'
          : 'Proving privately on your device — nothing leaves until signed.';

  return (
    <div
      role="dialog"
      aria-modal="true"
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(42,26,10,0.55)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
        zIndex: 1000,
      }}
    >
      <style>{PULSE}</style>
      <div
        style={{
          width: 'min(460px, 94vw)',
          maxHeight: '82vh',
          overflowY: 'auto',
          border: `1px solid ${T.text}`,
          background: T.bg,
          padding: 28,
          boxShadow: '0 24px 60px rgba(42,26,10,0.35)',
        }}
      >
        <div
          style={{
            fontFamily: F.mono,
            fontSize: 10,
            color: T.stone,
            letterSpacing: '0.14em',
            textTransform: 'uppercase',
          }}
        >
          Generating proof
        </div>
        <h2
          style={{
            fontFamily: F.serif,
            fontWeight: 300,
            fontSize: 34,
            lineHeight: 0.98,
            letterSpacing: '-0.03em',
            margin: '8px 0 20px',
            color: T.text,
          }}
        >
          {title}
        </h2>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          {operations.map((op, i) => (
            <div key={`${op.label}-${i}`}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <SectionOpener label={op.label} />
                {op.visibility === 'public' && (
                  <span
                    style={{
                      fontFamily: F.mono,
                      fontSize: 9,
                      color: T.accent2,
                      letterSpacing: '0.12em',
                      border: `1px solid ${T.accent2}`,
                      padding: '2px 6px',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    PUBLIC
                  </span>
                )}
              </div>
              {op.visibility === 'public' && (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'baseline',
                    justifyContent: 'space-between',
                    gap: 8,
                    margin: '6px 0 2px',
                  }}
                >
                  <span
                    style={{
                      fontFamily: F.mono,
                      fontSize: 9,
                      color: T.stoneSoft,
                      letterSpacing: '0.1em',
                      textTransform: 'uppercase',
                    }}
                  >
                    AVM L2 gas
                  </span>
                  <span
                    style={{
                      fontFamily: F.mono,
                      fontSize: 11,
                      color: op.l2Gas == null ? T.stoneSoft : T.accent2,
                      letterSpacing: '0.02em',
                    }}
                  >
                    {fmtGas(op.l2Gas)}
                  </span>
                </div>
              )}
              {/* Subcircuits, indented under their top-level operation. */}
              <div
                style={{
                  marginTop: 8,
                  marginLeft: 3,
                  paddingLeft: 14,
                  borderLeft: `1px solid ${T.ruleSoft}`,
                }}
              >
                {op.steps.length === 0 ? (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '5px 0' }}>
                    <Diamond
                      size={10}
                      color={T.text}
                      style={{ animation: 'unrugd-proving-pulse 1s ease-in-out infinite' }}
                    />
                    <span style={{ fontFamily: F.mono, fontSize: 11, color: T.stone, letterSpacing: '0.04em', textTransform: 'uppercase' }}>
                      Tracing circuits…
                    </span>
                  </div>
                ) : (
                  op.steps.map((step, j) => <StepRow key={`${step.name}-${j}`} step={step} />)
                )}
              </div>
            </div>
          ))}
        </div>

        <div style={{ height: 1, background: T.rule, margin: '20px 0 14px' }} />

        {hasPublicGas && (
          <div
            style={{
              display: 'flex',
              alignItems: 'baseline',
              justifyContent: 'space-between',
              gap: 8,
              marginBottom: 12,
            }}
          >
            <span
              style={{
                fontFamily: F.mono,
                fontSize: 10,
                color: T.stone,
                letterSpacing: '0.12em',
                textTransform: 'uppercase',
              }}
            >
              Total AVM L2 gas
            </span>
            <span
              style={{
                fontFamily: F.mono,
                fontSize: 12,
                color: totalL2Gas == null ? T.stoneSoft : T.accent2,
                letterSpacing: '0.02em',
              }}
            >
              {fmtGas(totalL2Gas)}
            </span>
          </div>
        )}

        <div
          style={{
            fontFamily: F.text,
            fontSize: 12,
            lineHeight: 1.5,
            color: phase === 'error' ? T.alert : T.stone,
          }}
        >
          {footer}
        </div>

        {txHashes.length > 0 && (
          <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 4 }}>
            {txHashes.map((h, i) => (
              <span key={i} style={{ fontFamily: F.mono, fontSize: 11, color: T.text }}>
                tx · {trunc(h)}
              </span>
            ))}
          </div>
        )}

        {(phase === 'done' || phase === 'error') && (
          <div style={{ marginTop: 18, display: 'flex', gap: 8 }}>
            {phase === 'done' ? (
              <PrimaryBtn onClick={onClose}>Done</PrimaryBtn>
            ) : (
              <GhostBtn onClick={onClose}>Close</GhostBtn>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
