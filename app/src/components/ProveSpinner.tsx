import { T, F } from '@/tokens';
import { Diamond } from './Diamond';
import { PrimaryBtn } from './PrimaryBtn';
import { GhostBtn } from './GhostBtn';
import type { ProveStage } from '@/data/proveCiphertext';

/* Spinner for the in-page zktls credit proof. Unlike the tx ProvingModal (which is paced by a
 * timer), this tracks the REAL stages emitted by `proveCiphertextInPage`'s `onStage` callback:
 * witness generation (encode + execute) -> proving -> verifying. */

const PULSE = '@keyframes unrugd-prove-pulse { 0%,100% { opacity: 1 } 50% { opacity: 0.25 } }';

// The three user-facing steps, and which one each raw ProveStage maps to.
const STEPS = ['Witness generation', 'Proving', 'Verifying'] as const;
const STAGE_STEP: Record<ProveStage, number> = { encode: 0, execute: 0, prove: 1, verify: 2 };
// Per-step elapsed-time keys, aligned by index with STEPS.
const STEP_TIME_KEYS = ['witgen', 'proving', 'verifying'] as const;

export interface ProveTimes {
  witgen?: number;
  proving?: number;
  verifying?: number;
}

export type ProvePhase = 'proving' | 'done' | 'error';

export interface ProveSpinnerProps {
  open: boolean;
  title?: string;
  stage: ProveStage;
  phase: ProvePhase;
  error?: string;
  /** Elapsed wall-clock (ms) per step, filled in as each step completes. */
  times?: ProveTimes;
  onClose: () => void;
}

const fmtMs = (ms?: number) =>
  ms == null ? '' : ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`;

export function ProveSpinner({
  open,
  title = 'Bank credit proof',
  stage,
  phase,
  error,
  times,
  onClose,
}: ProveSpinnerProps) {
  if (!open) return null;
  const active = STAGE_STEP[stage];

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
          width: 'min(420px, 94vw)',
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
            fontSize: 32,
            lineHeight: 0.98,
            letterSpacing: '-0.03em',
            margin: '8px 0 20px',
            color: T.text,
          }}
        >
          {title}
        </h2>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          {STEPS.map((label, i) => {
            const done = phase === 'done' || i < active;
            const erroring = phase === 'error' && i === active;
            const proving = phase === 'proving' && i === active;
            const markerColor = erroring
              ? T.alert
              : done
                ? T.accent
                : proving
                  ? T.text
                  : T.stoneSoft;
            const labelColor = done || proving ? T.text : T.stoneSoft;
            const elapsed = times?.[STEP_TIME_KEYS[i]];
            const note = done
              ? elapsed != null
                ? `done · ${fmtMs(elapsed)}`
                : 'done'
              : proving
                ? 'working…'
                : erroring
                  ? 'failed'
                  : '';
            return (
              <div key={label} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 0' }}>
                <Diamond
                  size={10}
                  color={markerColor}
                  style={proving ? { animation: 'unrugd-prove-pulse 1s ease-in-out infinite' } : undefined}
                />
                <span
                  style={{
                    flex: 1,
                    fontFamily: F.mono,
                    fontSize: 12,
                    letterSpacing: '0.04em',
                    color: labelColor,
                    textTransform: 'uppercase',
                  }}
                >
                  {label}
                </span>
                <span
                  style={{
                    fontFamily: F.mono,
                    fontSize: 10,
                    color: erroring ? T.alert : done ? T.accent : T.stoneSoft,
                    letterSpacing: '0.08em',
                  }}
                >
                  {note}
                </span>
              </div>
            );
          })}
        </div>

        <div style={{ height: 1, background: T.rule, margin: '20px 0 14px' }} />

        <div
          style={{
            fontFamily: F.text,
            fontSize: 12,
            lineHeight: 1.5,
            color: phase === 'error' ? T.alert : T.stone,
          }}
        >
          {phase === 'error'
            ? error ?? 'Proof generation failed.'
            : phase === 'done'
              ? 'Proof generated · verified locally on your device.'
              : 'Proving privately in your browser — this can take a little while; nothing leaves the device.'}
        </div>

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
