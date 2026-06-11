import { T, F } from '@/tokens';

/* Cumulative-yield chart for LP1. Static hi-fi reproduction — DEMO DATA, labelled as such below.
 * It cannot be derived from chain state: the sandbox chain is minutes old (no 12-month history),
 * repayment Transfer logs carry only amount_paid (not the interest/principal split), and
 * historical share prices would need archival simulates the node doesn't offer cheaply. */
export function YieldChart() {
  const pts = [0, 920, 2050, 3180, 4310, 5760, 7020, 8510, 9980, 11340, 12690, 13720, 14820];
  const max = 16000;
  const W = 560;
  const H = 150;
  const stepX = W / (pts.length - 1);
  const xy = (v: number, i: number): [number, number] => [i * stepX, H - (v / max) * H];
  const line = pts
    .map((v, i) => {
      const [x, y] = xy(v, i);
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  const area = `${line} L${W},${H} L0,${H} Z`;
  const months = ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D', 'J'];
  const lastIdx = pts.length - 1;
  const [lastX, lastY] = xy(pts[lastIdx]!, lastIdx);
  return (
    <div style={{ border: `1px solid ${T.rule}`, padding: '14px 16px 10px', background: T.cardBg }}>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: 'auto', display: 'block' }} preserveAspectRatio="none">
        {[0.25, 0.5, 0.75].map((g) => (
          <line key={g} x1="0" y1={H * g} x2={W} y2={H * g} stroke={T.ruleSoft} strokeWidth="1" />
        ))}
        <line x1="0" y1={H} x2={W} y2={H} stroke={T.rule} strokeWidth="1" />
        <path d={area} fill={T.accent} fillOpacity="0.12" />
        <path d={line} fill="none" stroke={T.accent} strokeWidth="2" />
        <rect
          x={lastX - 4}
          y={lastY - 4}
          width="8"
          height="8"
          transform={`rotate(45 ${lastX} ${lastY})`}
          fill={T.accent}
        />
      </svg>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          marginTop: 6,
          fontFamily: F.mono,
          fontSize: 9,
          color: T.stoneSoft,
          letterSpacing: '0.06em',
        }}
      >
        {months.map((m, i) => (
          <span key={i}>{m}</span>
        ))}
      </div>
      <div
        style={{
          marginTop: 8,
          fontFamily: F.mono,
          fontSize: 9,
          color: T.stone,
          letterSpacing: '0.06em',
        }}
      >
        illustrative shape — demo data, not derived from chain history
      </div>
    </div>
  );
}
