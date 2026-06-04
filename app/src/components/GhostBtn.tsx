import type { ButtonHTMLAttributes, CSSProperties, ReactNode } from 'react';
import { T, F } from '@/tokens';

type Props = ButtonHTMLAttributes<HTMLButtonElement> & {
  children: ReactNode;
  style?: CSSProperties;
};

export function GhostBtn({ children, style, ...rest }: Props) {
  return (
    <button
      {...rest}
      style={{
        padding: '11px 16px',
        background: 'transparent',
        color: T.text,
        fontFamily: F.sans,
        fontWeight: 500,
        fontSize: 12,
        letterSpacing: '0.05em',
        textTransform: 'uppercase',
        border: `1px solid ${T.text}`,
        cursor: 'pointer',
        ...style,
      }}
    >
      {children}
    </button>
  );
}
