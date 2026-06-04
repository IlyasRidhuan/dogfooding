import { T, F } from '@/tokens';
import { GhostBtn } from './GhostBtn';
import { PrimaryBtn } from './PrimaryBtn';

type Props = {
  status: string;
  secondary?: string | null;
  primary?: string;
  primaryDisabled?: boolean;
  onPrimary?: () => void;
  onSecondary?: () => void;
};

export function StepFooter({
  status,
  secondary = 'Back',
  primary = 'Continue',
  primaryDisabled,
  onPrimary,
  onSecondary,
}: Props) {
  return (
    <div
      style={{
        position: 'absolute',
        left: 0,
        right: 0,
        bottom: 0,
        height: 64,
        padding: '0 48px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        borderTop: `1px solid ${T.rule}`,
        background: T.cardBg,
      }}
    >
      <span
        style={{
          fontFamily: F.mono,
          fontSize: 10,
          color: T.stone,
          letterSpacing: '0.08em',
          textTransform: 'uppercase',
        }}
      >
        {status}
      </span>
      <div style={{ display: 'flex', gap: 10 }}>
        {secondary && <GhostBtn onClick={onSecondary}>{secondary}</GhostBtn>}
        <PrimaryBtn
          onClick={onPrimary}
          style={primaryDisabled ? { opacity: 0.4, pointerEvents: 'none' } : undefined}
        >
          {primary}
        </PrimaryBtn>
      </div>
    </div>
  );
}
