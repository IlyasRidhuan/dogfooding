import type { ReactNode } from 'react';
import { T, F } from '@/tokens';

type Props = { label: ReactNode; value: ReactNode };

/* Terms / parameters list row — labelled, hairline-divided. */
export function TermKv({ label, value }: Props) {
  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: '160px 1fr',
        gap: 16,
        padding: '10px 0',
        borderBottom: `1px solid ${T.ruleSoft}`,
        fontSize: 13,
        alignItems: 'baseline',
        fontFamily: F.text,
      }}
    >
      <span style={{ color: T.stone }}>{label}</span>
      <span style={{ color: T.text }}>{value}</span>
    </div>
  );
}
