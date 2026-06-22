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

// Compact gas: 701,569 → "701.6k", 1,400,000 → "1.4M", 512 → "512". Trailing zeros trimmed.
const fmtGasC = (g?: number) =>
  g == null
    ? 'N/A'
    : g >= 1e6
      ? `${(g / 1e6).toFixed(2).replace(/\.?0+$/, '')}M`
      : g >= 1e3
        ? `${(g / 1e3).toFixed(1).replace(/\.0$/, '')}k`
        : `${g}`;

// Fee in AZT: ≥1 → 2dp ("2.36"); <1 → 2 sig figs ("0.21").
const fmtAzt = (a: number) => (a >= 1 ? a.toFixed(2) : a.toPrecision(2));
// Fee in USD: up to 4dp, trailing zeros trimmed ("$0.05", "$0.004").
const fmtUsd = (u: number) => `$${parseFloat(u.toFixed(4))}`;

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
                {/* Fee headline — real gas cost in AZT (Fee Juice) + USDT charged via the FPC at
                    1 AZT = $0.02. Undefined when the op fell back to default Fee Juice. */}
                {op.feeAzt != null && (
                  <span
                    style={{
                      fontFamily: F.mono,
                      fontSize: 11,
                      color: T.accent,
                      letterSpacing: '0.02em',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {fmtAzt(op.feeAzt)} AZT
                    {op.feeUsd != null && `  ${fmtUsd(op.feeUsd)}`}
                  </span>
                )}
              </div>
              {/* One muted gas line: total L2 · total DA · the public (AVM) slice — so the AVM
                  figure reads as a PART of L2, not a competing row. txL2Gas/txDaGas are the whole
                  tx (the fee basis, incl. private side effects); l2Gas is the public/AVM portion
                  (only set for public ops, else "no public"). */}
              {(() => {
                const total = op.txL2Gas != null;
                const pub = op.l2Gas != null ? `${fmtGasC(op.l2Gas)} public` : 'no public';
                const line = total
                  ? `${fmtGasC(op.txL2Gas)} L2 · ${(op.txDaGas ?? 0).toLocaleString()} DA · ${pub}`
                  : op.l2Gas != null
                    ? `${fmtGasC(op.l2Gas)} L2 (public/AVM)`
                    : null;
                if (line == null) return null;
                return (
                  <div
                    style={{
                      margin: '5px 0 2px',
                      fontFamily: F.mono,
                      fontSize: 10,
                      color: T.stoneSoft,
                      letterSpacing: '0.04em',
                    }}
                  >
                    <span style={{ letterSpacing: '0.12em', textTransform: 'uppercase' }}>gas</span>
                    &nbsp;&nbsp;{line}
                  </div>
                );
              })()}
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
              Total public L2 gas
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
