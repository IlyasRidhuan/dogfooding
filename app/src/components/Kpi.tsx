import type { ReactNode } from 'react';
import { T, F } from '@/tokens';

type Props = { label: ReactNode; value: ReactNode; sub?: ReactNode; highlight?: boolean; right?: boolean };

export function Kpi({ label, value, sub, highlight, right }: Props) {
  return (
    <div
      style={{
        padding: '14px 18px',
        borderRight: right ? 'none' : `1px solid ${T.rule}`,
        background: highlight ? T.statusBg : 'transparent',
        display: 'flex',
        flexDirection: 'column',
        gap: 4,
      }}
    >
      <span
        style={{
          fontFamily: F.mono,
          fontSize: 10,
          color: T.stone,
          letterSpacing: '0.10em',
          textTransform: 'uppercase',
        }}
      >
        {label}
      </span>
      <span
        style={{
          fontFamily: F.serif,
          fontSize: 28,
          fontWeight: 300,
          letterSpacing: '-0.03em',
          lineHeight: 1,
          color: highlight ? T.statusFg : T.text,
        }}
      >
        {value}
      </span>
      <span style={{ fontFamily: F.mono, fontSize: 10, color: T.stone, letterSpacing: '0.04em' }}>{sub}</span>
    </div>
  );
}
