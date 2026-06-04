import type { CSSProperties } from 'react';
import { T } from '@/tokens';

type Props = { size?: number; color?: string; style?: CSSProperties };

const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 40 40'><path fill-rule='evenodd' d='M20 0 L40 20 L20 40 L0 20Z M20 5 L35 20 L20 35 L5 20Z M30 20 L20 10 L10 20 L20 30Z M25 20 L20 15 L15 20 L20 25Z'/></svg>`;
const url = `url("data:image/svg+xml;utf8,${svg.replace(/#/g, '%23')}")`;

export function Diamond({ size = 12, color = T.diamond, style }: Props) {
  return (
    <span
      style={{
        display: 'inline-block',
        width: size,
        height: size,
        background: color,
        WebkitMask: `${url} center/contain no-repeat`,
        mask: `${url} center/contain no-repeat`,
        flexShrink: 0,
        ...style,
      }}
    />
  );
}
