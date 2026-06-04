import type { ReactNode } from 'react';
import { T, F } from '@/tokens';

type Props = { label: ReactNode; value: ReactNode; sub?: ReactNode };

export function Stat({ label, value, sub }: Props) {
  return (
    <div>
      <div style={{ fontFamily: F.mono, fontSize: 10, color: T.stone, letterSpacing: '0.10em', textTransform: 'uppercase' }}>
        {label}
      </div>
      <div
        style={{
          fontFamily: F.serif,
          fontSize: 22,
          fontWeight: 300,
          letterSpacing: '-0.03em',
          lineHeight: 1,
          marginTop: 4,
          color: T.text,
        }}
      >
        {value}
      </div>
      {sub && (
        <div style={{ fontFamily: F.mono, fontSize: 10, color: T.stone, letterSpacing: '0.04em', marginTop: 3 }}>
          {sub}
        </div>
      )}
    </div>
  );
}
