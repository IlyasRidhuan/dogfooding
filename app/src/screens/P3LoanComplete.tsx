import { useNavigate } from 'react-router-dom';
import { T, F } from '@/tokens';
import { UNRUGD_RATE } from '@/data/quote';
import {
  Chrome,
  Diamond,
  GhostBtn,
  KV,
  ProgressDiamonds,
  SectionOpener,
  Stat,
  StatusBadge,
} from '@/components';

export function P3LoanComplete() {
  const nav = useNavigate();
  return (
    <Chrome tab="UNRUGD — loan paid off" url="unrugd.xyz/loans/L-0182/closed" navActive="loans">
      <div
        style={{
          padding: '24px 48px 16px',
          display: 'flex',
          flexDirection: 'column',
          gap: 16,
          position: 'relative',
        }}
      >
        <div>
          <div
            style={{
              fontFamily: F.mono,
              fontSize: 10,
              color: T.stone,
              letterSpacing: '0.14em',
              textTransform: 'uppercase',
              display: 'flex',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <Diamond size={9} color={T.accent2} /> Final payment posted · 14:32 UTC · Tx 0x9e1c…8f44
          </div>
          <h1
            style={{
              fontFamily: F.serif,
              fontWeight: 300,
              fontSize: 76,
              lineHeight: 0.92,
              letterSpacing: '-0.045em',
              margin: '8px 0 0',
              color: T.text,
            }}
          >
            Paid off. <em style={{ fontStyle: 'italic', color: T.accent2 }}>Loan closed.</em>
          </h1>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <SectionOpener label="Loan №L-0182 · Studio runway, Q3">
            <StatusBadge status="paid" />
          </SectionOpener>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1.6fr 1fr 0.7fr 0.7fr 0.7fr',
              gap: 22,
              alignItems: 'center',
            }}
          >
            <div>
              <div
                style={{
                  fontFamily: F.mono,
                  fontSize: 10,
                  color: T.stone,
                  letterSpacing: '0.10em',
                  textTransform: 'uppercase',
                }}
              >
                remaining
              </div>
              <div
                style={{
                  fontFamily: F.serif,
                  fontWeight: 300,
                  fontSize: 38,
                  letterSpacing: '-0.035em',
                  lineHeight: 0.95,
                  marginTop: 2,
                  color: T.text,
                }}
              >
                $0{' '}
                <span
                  style={{
                    fontSize: 13,
                    color: T.stone,
                    fontFamily: F.mono,
                    letterSpacing: '0.04em',
                  }}
                >
                  · closed
                </span>
              </div>
            </div>
            <div>
              <div
                style={{
                  fontFamily: F.mono,
                  fontSize: 10,
                  color: T.stone,
                  letterSpacing: '0.10em',
                  textTransform: 'uppercase',
                }}
              >
                progress
              </div>
              <div style={{ marginTop: 6 }}>
                <ProgressDiamonds paid={18} />
              </div>
            </div>
            <Stat label="paid" value="$13,413" sub="18 of 18" />
            <Stat label="term" value="18 mo" sub="on time" />
            <Stat label="rate" value={`${UNRUGD_RATE}%`} sub="fixed" />
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1.1fr 1fr 1fr', gap: 14 }}>
          <div
            style={{
              border: `1px solid ${T.rule}`,
              background: T.cardBg,
              padding: 18,
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            <SectionOpener label="Final receipt" />
            <div
              style={{
                fontFamily: F.serif,
                fontWeight: 300,
                fontSize: 40,
                letterSpacing: '-0.04em',
                lineHeight: 0.9,
                marginTop: 10,
                color: T.text,
              }}
            >
              $745.20
            </div>
            <div style={{ height: 1, background: T.ruleSoft, margin: '12px 0' }} />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              <KV label="Total paid" value="$13,413.60" />
              <KV label="Total interest" value="$913.60" />
              <KV label="Term" value="18 mo · on time" />
              <KV label="Late / missed" value="0" />
            </div>
            <div style={{ marginTop: 12 }}>
              <GhostBtn style={{ width: '100%', justifyContent: 'center', display: 'flex' }}>
                Download final receipt
              </GhostBtn>
            </div>
          </div>

          <div style={{ border: `1px solid ${T.rule}`, padding: 18, display: 'flex', flexDirection: 'column' }}>
            <SectionOpener label="Credit score" />
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginTop: 10 }}>
              <span
                style={{
                  fontFamily: F.serif,
                  fontSize: 44,
                  fontWeight: 300,
                  letterSpacing: '-0.04em',
                  lineHeight: 1,
                  color: T.text,
                }}
              >
                763
              </span>
              <span style={{ fontFamily: F.mono, fontSize: 11, color: T.accent, letterSpacing: '0.04em' }}>↑ 39</span>
            </div>
            <div style={{ height: 1, background: T.ruleSoft, margin: '12px 0' }} />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              <KV label="On-time payments" value="18 / 18" />
              <KV label="Loans repaid" value="4" />
              <KV label="Default rate" value="0%" />
              <KV label="Best rate offered" value="6.2%" />
            </div>
          </div>

          <div
            style={{
              border: `1px solid ${T.text}`,
              background: T.btnBg,
              color: T.btnFg,
              padding: 18,
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <Diamond size={9} color={T.btnBullet} />
              <span
                style={{
                  fontFamily: F.mono,
                  fontSize: 10,
                  letterSpacing: '0.14em',
                  textTransform: 'uppercase',
                  opacity: 0.75,
                }}
              >
                What's next
              </span>
            </div>
            <div
              style={{
                fontFamily: F.serif,
                fontWeight: 300,
                fontSize: 26,
                letterSpacing: '-0.03em',
                lineHeight: 1.05,
                marginTop: 10,
              }}
            >
              You can borrow again.
            </div>
            <div style={{ height: 1, background: T.btnFg, opacity: 0.25, margin: '12px 0' }} />
            <div style={{ fontFamily: F.text, fontSize: 12, lineHeight: 1.5, opacity: 0.9 }}>
              Your record raised your limit to <strong style={{ fontWeight: 600 }}>$80,000</strong> at{' '}
              <strong style={{ fontWeight: 600 }}>6.2% APR</strong>. The rate holds for 90 days.
            </div>
            <div style={{ marginTop: 'auto', paddingTop: 14, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <button
                onClick={() => nav('/borrow')}
                style={{
                  padding: '10px 16px',
                  background: T.btnFg,
                  color: T.btnBg,
                  fontFamily: F.sans,
                  fontWeight: 500,
                  fontSize: 12,
                  letterSpacing: '0.05em',
                  textTransform: 'uppercase',
                  border: 0,
                  cursor: 'pointer',
                }}
              >
                Take another loan →
              </button>
            </div>
          </div>
        </div>
      </div>
    </Chrome>
  );
}
