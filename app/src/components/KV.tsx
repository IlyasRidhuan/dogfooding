import type { ReactNode } from 'react';
import { T, F } from '@/tokens';

type Props = { label: ReactNode; value: ReactNode; big?: boolean };

export function KV({ label, value, big }: Props) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
      <span style={{ fontFamily: F.text, fontSize: 13, color: T.stone }}>{label}</span>
      <span
        style={{
          fontFamily: big ? F.serif : F.sans,
          fontSize: big ? 22 : 13,
          fontWeight: big ? 300 : 500,
          letterSpacing: big ? '-0.03em' : 0,
          color: T.text,
        }}
      >
        {value}
      </span>
    </div>
  );
}
