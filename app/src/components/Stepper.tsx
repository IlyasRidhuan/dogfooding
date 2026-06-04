import { Fragment } from 'react';
import { T, F } from '@/tokens';
import { Solid } from './Solid';

type Props = {
  active?: number;
  done?: boolean;
  steps?: string[];
};

export function Stepper({
  active = 1,
  done = false,
  steps = ['Pick sources', 'Generate proofs', 'Get a quote'],
}: Props) {
  return (
    <div
      style={{
        height: 52,
        padding: '0 48px',
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        borderBottom: `1px solid ${T.rule}`,
        background: T.cardBg,
      }}
    >
      {steps.map((label, i) => {
        const n = i + 1;
        const isActive = !done && n === active;
        const isComplete = done || n < active;
        return (
          <Fragment key={label}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span
                style={{
                  width: 18,
                  height: 18,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Solid
                  size={isComplete || isActive ? 11 : 8}
                  color={isComplete || isActive ? T.text : T.stoneSoft}
                  hollow={!isComplete && !isActive}
                />
              </span>
              <span
                style={{
                  fontFamily: F.sans,
                  fontSize: 12,
                  color: isActive || isComplete ? T.text : T.stone,
                  fontWeight: isActive ? 500 : 400,
                }}
              >
                {label}
              </span>
            </div>
            {i < steps.length - 1 && (
              <span style={{ flex: '0 0 28px', height: 1, background: T.rule }} />
            )}
          </Fragment>
        );
      })}
      <span
        style={{
          marginLeft: 'auto',
          fontFamily: F.mono,
          fontSize: 10,
          color: T.stone,
          letterSpacing: '0.10em',
          textTransform: 'uppercase',
        }}
      >
        {done ? 'Underwriting complete' : `Step ${active} of ${steps.length}`}
      </span>
    </div>
  );
}
