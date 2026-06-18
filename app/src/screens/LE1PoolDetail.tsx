import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { T, F } from '@/tokens';
import { Chrome, Kpi, PrimaryBtn, SectionOpener, TermKv } from '@/components';
import { POOL } from '@/data/fixtures';
import { useAztec } from '@/aztec/AztecProvider';
import { fetchPoolStats } from '@/data/pool';

const APY = [6.4, 6.8, 7.1, 6.9, 7.0, 7.3, 7.4, 7.6, 7.5, 7.7, 7.8, 7.6];

export function LE1PoolDetail() {
  const nav = useNavigate();
  const { shares, vault, accounts } = useAztec();
  const [totalAssets, setTotalAssets] = useState<bigint | null>(null);

  useEffect(() => {
    let cancelled = false;
    const owner = accounts.lender.address;
    (async () => {
      try {
        const stats = await fetchPoolStats(vault, shares, owner);
        if (cancelled) return;
        setTotalAssets(stats.totalAssets);
      } catch {
        /* leave fixtures in place */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [shares, vault, accounts]);

  // Live assets under management once loaded; fall back to the fixture label meanwhile.
  const poolSizeLabel =
    totalAssets === null
      ? POOL.sizeLabel
      : `$${Number(totalAssets).toLocaleString()}`;

  const W = 600;
  const H = 170;
  const x = (i: number) => (i / (APY.length - 1)) * W;
  const y = (v: number) => H - ((v - 6) / 2) * H;
  const line = APY.map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(0)},${y(v).toFixed(0)}`).join(' ');
  const area = `${line} L${W},${H} L0,${H} Z`;
  const lastIdx = APY.length - 1;
  return (
    <Chrome tab="UNRUGD · USDC pool" url="unrugd.xyz/pool/usdc" navActive="pool" persona="lender">
      <div
        style={{
          flex: 1,
          padding: '24px 48px 16px',
          position: 'relative',
          display: 'flex',
          flexDirection: 'column',
          gap: 16,
          overflow: 'hidden',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between' }}>
          <div>
            <div
              style={{
                fontFamily: F.mono,
                fontSize: 10,
                color: T.stone,
                letterSpacing: '0.14em',
                textTransform: 'uppercase',
              }}
            >
              Pool / USDC · v1
            </div>
            <h1
              style={{
                fontFamily: F.serif,
                fontWeight: 300,
                fontSize: 48,
                lineHeight: 0.95,
                letterSpacing: '-0.04em',
                margin: '6px 0 0',
                color: T.text,
              }}
            >
              USDC lending pool
            </h1>
            <p
              style={{
                marginTop: 6,
                fontFamily: F.text,
                fontSize: 13,
                color: T.stone,
                maxWidth: 600,
                lineHeight: 1.45,
              }}
            >
              Open to any depositor. Funds are routed to identity-verified borrowers at one shared rate. Returns paid
              in USDC.
            </p>
          </div>
          <PrimaryBtn onClick={() => nav('/pool/deposit')}>Deposit</PrimaryBtn>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', border: `1px solid ${T.text}` }}>
          <Kpi label="Net APY" value="7.6%" sub="↑ 0.2% / 30d" highlight />
          <Kpi label="Pool size" value={poolSizeLabel} sub="+$1.4M / 30d" />
          <Kpi label="Utilisation" value="78%" sub="target 70–85%" />
          <Kpi label="Active loans" value="1,284" sub="avg $14.2k" />
          <Kpi label="12mo defaults" value="1.8%" sub="net of recoveries" />
          <Kpi label="Insurance buffer" value="$640k" sub="2.6% of pool" right />
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1.4fr 1fr', gap: 18 }}>
          <div
            style={{
              border: `1px solid ${T.rule}`,
              padding: 16,
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            <SectionOpener label="Net APY · trailing 12 months" />
            <svg
              viewBox={`0 0 ${W} ${H}`}
              preserveAspectRatio="none"
              style={{ width: '100%', height: 150, marginTop: 12, display: 'block' }}
            >
              {[0.25, 0.5, 0.75].map((g) => (
                <line key={g} x1="0" y1={H * g} x2={W} y2={H * g} stroke={T.ruleSoft} strokeWidth="1" />
              ))}
              <line x1="0" y1={H} x2={W} y2={H} stroke={T.rule} strokeWidth="1" />
              <path d={area} fill={T.accent} fillOpacity="0.12" />
              <path d={line} fill="none" stroke={T.accent} strokeWidth="2" />
              <rect
                x={x(lastIdx) - 4}
                y={y(APY[lastIdx]!) - 4}
                width="8"
                height="8"
                transform={`rotate(45 ${x(lastIdx)} ${y(APY[lastIdx]!)})`}
                fill={T.accent}
              />
            </svg>
            <div
              style={{
                marginTop: 6,
                display: 'flex',
                justifyContent: 'space-between',
                fontFamily: F.mono,
                fontSize: 10,
                color: T.stoneSoft,
                letterSpacing: '0.06em',
              }}
            >
              <span>May '25</span>
              <span>May '26</span>
            </div>
          </div>

          <div style={{ border: `1px solid ${T.rule}`, padding: 16 }}>
            <SectionOpener label="Loan size distribution" />
            <div style={{ marginTop: 12 }}>
              {[
                { band: '$500 — $2k',   pct: 18, n: '231 loans' },
                { band: '$2k — $10k',   pct: 34, n: '436 loans' },
                { band: '$10k — $50k',  pct: 32, n: '411 loans' },
                { band: '$50k — $250k', pct: 16, n: '206 loans' },
              ].map((b) => (
                <div key={b.band} style={{ marginBottom: 12 }}>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontFamily: F.text,
                      fontSize: 12,
                      marginBottom: 4,
                      color: T.text,
                    }}
                  >
                    <span>{b.band}</span>
                    <span style={{ fontFamily: F.mono, color: T.stone }}>
                      {b.pct}% · {b.n}
                    </span>
                  </div>
                  <div style={{ height: 6, background: T.cardBg, border: `1px solid ${T.rule}` }}>
                    <div style={{ height: '100%', width: `${b.pct * 2.6}%`, background: T.accent }} />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 18 }}>
          <div>
            <SectionOpener label="Withdrawal terms" />
            <div style={{ marginTop: 6 }}>
              <TermKv label="Lockup" value="None · 7-day notice" />
              <TermKv label="Min deposit" value="$100" />
              <TermKv label="Fees" value="10% performance · 0 management" />
              <TermKv label="Compounding" value="Daily, paid weekly" />
            </div>
          </div>
          <div>
            <SectionOpener label="Risk parameters" />
            <div style={{ marginTop: 6 }}>
              <TermKv label="Max loan size" value="$250k per borrower" />
              <TermKv label="Concentration cap" value="5% of pool per borrower" />
              <TermKv label="Insurance buffer" value="$640k · first-loss to 2.6%" />
              <TermKv label="Audits" value="Spearbit Jan '26 · ToB Mar '26" />
            </div>
          </div>
        </div>
      </div>
    </Chrome>
  );
}
