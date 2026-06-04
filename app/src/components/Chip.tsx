import type { CSSProperties, ReactNode } from 'react';
import { T, F } from '@/tokens';

type Props = { children: ReactNode; active?: boolean; style?: CSSProperties };

export function Chip({ children, active, style }: Props) {
  return (
    <span
      style={{
        padding: '7px 13px',
        fontFamily: F.sans,
        fontSize: 12,
        fontWeight: 500,
        border: `1px solid ${active ? T.text : T.rule}`,
        background: active ? T.statusBg : 'transparent',
        color: active ? T.statusFg : T.stone,
        ...style,
      }}
    >
      {children}
    </span>
  );
}
