import type { ReactNode } from 'react';
import { T, F } from '@/tokens';
import { Diamond } from './Diamond';

type Props = { label: string; children?: ReactNode; dim?: boolean };

export function SectionOpener({ label, children, dim }: Props) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
      <Diamond size={9} color={dim ? T.stone : T.diamond} />
      <span
        style={{
          fontFamily: F.mono,
          fontSize: 10,
          color: dim ? T.stone : T.text,
          letterSpacing: '0.14em',
          textTransform: 'uppercase',
          whiteSpace: 'nowrap',
        }}
      >
        {label}
      </span>
      <div style={{ flex: 1, height: 1, background: T.rule }} />
      {children}
    </div>
  );
}
