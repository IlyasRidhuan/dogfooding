import { T } from '@/tokens';
import { Solid } from './Solid';

type Props = { total?: number; paid?: number };

export function ProgressDiamonds({ total = 18, paid = 3 }: Props) {
  return (
    <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
      {Array.from({ length: total }).map((_, i) => {
        if (i < paid) return <Solid key={i} size={7} color={T.text} />;
        if (i === paid) return <Solid key={i} size={8} color={T.text} hollow />;
        return <Solid key={i} size={5} color={T.stoneSoft} hollow />;
      })}
    </div>
  );
}
