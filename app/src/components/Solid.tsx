import type { CSSProperties } from 'react';
import { T } from '@/tokens';

type Props = { size?: number; color?: string; hollow?: boolean; style?: CSSProperties };

export function Solid({ size = 10, color = T.text, hollow, style }: Props) {
  return (
    <span
      style={{
        display: 'inline-block',
        width: size,
        height: size,
        transform: 'rotate(45deg)',
        background: hollow ? 'transparent' : color,
        border: hollow ? `1px solid ${color}` : 'none',
        flexShrink: 0,
        ...style,
      }}
    />
  );
}
