import { T, F, type LoanStatus } from '@/tokens';
import { Solid } from './Solid';

type Props = { status?: LoanStatus; sub?: string | null; size?: 'sm' | 'md' };

const variants: Record<LoanStatus, { bg: string; fg: string; border: string; label: string }> = {
  'on-track': { bg: T.statusBg,    fg: T.statusFg, border: T.statusBorder, label: 'on track' },
  'late':     { bg: 'transparent', fg: T.alert,    border: T.alert,        label: 'late' },
  'default':  { bg: T.alert,       fg: T.bg,       border: T.alert,        label: 'in default' },
  'paid':     { bg: 'transparent', fg: T.text,     border: T.text,         label: 'paid off' },
};

export function StatusBadge({ status = 'on-track', sub, size = 'md' }: Props) {
  const v = variants[status];
  const pad = size === 'sm' ? '3px 8px' : '5px 10px';
  const fs  = size === 'sm' ? 10 : 11;
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 7,
        padding: pad,
        border: `1px solid ${v.border}`,
        background: v.bg,
        color: v.fg,
        fontFamily: F.sans,
        fontSize: fs,
        fontWeight: 500,
        lineHeight: 1,
      }}
    >
      <Solid size={5} color={v.fg} />
      {v.label}
      {sub && (
        <span style={{ fontFamily: F.mono, fontSize: fs - 1, letterSpacing: '0.04em', opacity: 0.7, marginLeft: 2 }}>
          · {sub}
        </span>
      )}
    </span>
  );
}
