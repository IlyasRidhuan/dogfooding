import { T, F } from '@/tokens';
import { SectionOpener } from '@/components';

const VIZ_W = 460;
const VIZ_H = 560;

const SOURCES: Array<[string, number]> = [
  ['Credit bureau', 7],
  ['Social vouches', 6],
  ['Income', 6],
  ['Identity', 5],
  ['On-chain history', 5],
];

export function R1BarsScore() {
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
        gap: 14,
        position: 'relative',
        boxSizing: 'border-box',
      }}
    >
      <SectionOpener label="Your UNRUGD score" />
      <div
        style={{
          fontFamily: F.serif,
          fontSize: 120,
          fontWeight: 300,
          letterSpacing: '-0.05em',
          lineHeight: 0.85,
          color: T.text,
        }}
      >
        724
      </div>
      <div style={{ fontFamily: F.mono, fontSize: 11, color: T.stone, letterSpacing: '0.04em' }}>
        ↑ 18 this month · 300 — 850 range
      </div>
      <div style={{ height: 1, background: T.rule, margin: '4px 0' }} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {SOURCES.map(([name, w]) => (
          <div
            key={name}
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 100px 26px',
              alignItems: 'center',
              gap: 10,
            }}
          >
            <span style={{ fontFamily: F.text, fontSize: 12, color: T.text }}>{name}</span>
            <div
              style={{
                height: 6,
                background: T.cardBg,
                border: `1px solid ${T.rule}`,
                position: 'relative',
              }}
            >
              <div style={{ position: 'absolute', inset: 0, width: `${w * 11}%`, background: T.accent }} />
            </div>
            <span style={{ fontFamily: F.mono, fontSize: 11, color: T.stone, textAlign: 'right' }}>+{w}</span>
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
        R-01 · familiar credit-score look
      </div>
    </div>
  );
}
