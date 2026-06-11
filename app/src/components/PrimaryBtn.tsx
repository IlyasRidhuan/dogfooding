import type { ButtonHTMLAttributes, CSSProperties, ReactNode } from 'react';
import { T, F } from '@/tokens';
import { Diamond } from './Diamond';

type Props = ButtonHTMLAttributes<HTMLButtonElement> & {
  children: ReactNode;
  style?: CSSProperties;
};

export function PrimaryBtn({ children, style, ...rest }: Props) {
  return (
    <button
      {...rest}
      style={{
        padding: '11px 18px',
        background: T.btnBg,
        color: T.btnFg,
        fontFamily: F.sans,
        fontWeight: 500,
        fontSize: 12,
        letterSpacing: '0.05em',
        textTransform: 'uppercase',
        border: 0,
        cursor: rest.disabled ? 'not-allowed' : 'pointer',
        opacity: rest.disabled ? 0.4 : 1,
        display: 'inline-flex',
        alignItems: 'center',
        gap: 10,
        ...style,
      }}
    >
      <Diamond size={9} color={T.btnBullet} />
      {children}
      <span style={{ marginLeft: 2 }}>→</span>
    </button>
  );
}
