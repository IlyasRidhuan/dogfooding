import { T } from '@/tokens';
import { Solid } from './Solid';

type Props = {
  total?: number;
  paid?: number;
  /** 0-based indices of completed installments that were paid late — shown grey, not black. */
  lateIndices?: number[];
  /** The next-due (current) installment is itself overdue — its marker shows in the late colour. */
  overdue?: boolean;
};

export function ProgressDiamonds({ total = 18, paid = 3, lateIndices, overdue }: Props) {
  const late = lateIndices && lateIndices.length ? new Set(lateIndices) : null;
  return (
    <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
      {Array.from({ length: total }).map((_, i) => {
        // Completed: grey if that payment was made late, otherwise the usual black.
        if (i < paid) return <Solid key={i} size={7} color={late?.has(i) ? T.stone : T.text} />;
        // Next due: alert-tinted hollow when overdue, otherwise the usual black hollow.
        if (i === paid) return <Solid key={i} size={8} color={overdue ? T.alert : T.text} hollow />;
        return <Solid key={i} size={5} color={T.stoneSoft} hollow />;
      })}
    </div>
  );
}
