import { T, F } from '@/tokens';
import { SectionOpener } from '@/components';

const VIZ_W = 460;
const VIZ_H = 560;

const SEGMENTS = [
  { name: 'Credit bureau',    pct: 28 },
  { name: 'Income',           pct: 24 },
  { name: 'On-chain history', pct: 18 },
  { name: 'DAO',              pct: 10 },
  { name: 'Identity',         pct: 8 },
  { name: 'Vouches',          pct: 7 },
  { name: 'Other',            pct: 5 },
];

const fill = (i: number): string =>
  [T.text, T.accent, T.stone, T.accent2, T.stoneSoft, T.text, T.rule][i] ?? T.text;

export function R2Portfolio() {
  return (
    <div
      style={{
        width: VIZ_W,
        height: VIZ_H,
        background: T.bg,
        padding: 28,
        fontFamily: F.sans,
        color: T.text,
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
        position: 'relative',
        boxSizing: 'border-box',
      }}
    >
      <SectionOpener label="Approved limit composition" />
      <div
        style={{
          fontFamily: F.serif,
          fontSize: 60,
          fontWeight: 300,
          letterSpacing: '-0.04em',
          lineHeight: 0.9,
          color: T.text,
        }}
      >
        $24,800
      </div>
      <div style={{ display: 'flex', height: 26, border: `1px solid ${T.text}`, marginTop: 6 }}>
        {SEGMENTS.map((s, i) => (
          <div
            key={s.name}
            style={{
              width: `${s.pct}%`,
              background: fill(i),
              borderRight: i < SEGMENTS.length - 1 ? `1px solid ${T.bg}` : 'none',
            }}
          />
        ))}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', marginTop: 4 }}>
        {SEGMENTS.map((s, i) => (
          <div
            key={s.name}
            style={{
              display: 'grid',
              gridTemplateColumns: '14px 1fr 64px 40px',
              alignItems: 'center',
              gap: 10,
              padding: '7px 0',
              borderBottom: `1px solid ${T.ruleSoft}`,
            }}
          >
            <span style={{ width: 11, height: 11, background: fill(i), border: `1px solid ${T.text}` }} />
            <span style={{ fontFamily: F.text, fontSize: 12, color: T.text }}>{s.name}</span>
            <span style={{ fontFamily: F.mono, fontSize: 11, color: T.stone, textAlign: 'right' }}>
              ${(248 * s.pct).toLocaleString()}
            </span>
            <span style={{ fontFamily: F.mono, fontSize: 11, color: T.stone, textAlign: 'right' }}>{s.pct}%</span>
          </div>
        ))}
      </div>
      <div
        style={{
          marginTop: 'auto',
          fontFamily: F.mono,
          fontSize: 9,
          color: T.stoneSoft,
          letterSpacing: '0.06em',
          textTransform: 'uppercase',
        }}
      >
        R-02 · portfolio metaphor: diversify to grow
      </div>
    </div>
  );
}
