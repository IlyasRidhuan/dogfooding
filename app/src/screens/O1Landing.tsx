import { useNavigate } from 'react-router-dom';
import { T, F } from '@/tokens';
import { Chrome, Diamond, PrimaryBtn, GhostBtn } from '@/components';
import { UNRUGD_RATE } from '@/data/quote';

export function O1Landing() {
  const nav = useNavigate();
  return (
    <Chrome tab="UNRUGD — borrow without collateral" url="unrugd.xyz" navActive="borrow">
      <div
        style={{
          flex: 1,
          padding: '52px 48px',
          display: 'grid',
          gridTemplateColumns: '1.1fr 1fr',
          gap: 56,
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
              marginBottom: 22,
            }}
          >
            What it is
          </div>
          <h1
            style={{
              fontFamily: F.serif,
              fontWeight: 300,
              fontSize: 72,
              lineHeight: 0.9,
              letterSpacing: '-0.04em',
              margin: 0,
              color: T.text,
              textWrap: 'pretty',
            }}
          >
            Loan
          </h1>
          <h1
            style={{
              fontFamily: F.serif,
              fontWeight: 300,
              fontSize: 72,
              lineHeight: 0.9,
              letterSpacing: '-0.04em',
              margin: 0,
              color: T.text,
              textWrap: 'pretty',
              textDecoration: 'line-through',
            }}
          >
            Collateral
          </h1>
          <p
            style={{
              marginTop: 26,
              fontFamily: F.text,
              fontSize: 16,
              lineHeight: 1.5,
              color: T.stone,
              maxWidth: 460,
            }}
          >
            UNRUGD underwrites you on your credit score, not collateral. Bring proof of who you are and how you've behaved,
            and we will quote you a rate. Nothing you share is revealed on-chain.
          </p>
          <div style={{ marginTop: 32, display: 'flex', gap: 12 }}>
            <PrimaryBtn onClick={() => nav('/apply/sources')}>Begin application</PrimaryBtn>
            <GhostBtn>How underwriting works</GhostBtn>
          </div>
          <div style={{ marginTop: 48, display: 'flex', gap: 40 }}>
            {([['avg. rate', `${UNRUGD_RATE}%`], ['to a quote', '2 min'], ['range', '$500 — $250k']] as const).map(([l, v]) => (
              <div key={l}>
                <div
                  style={{
                    fontFamily: F.mono,
                    fontSize: 10,
                    color: T.stone,
                    letterSpacing: '0.10em',
                    textTransform: 'uppercase',
                  }}
                >
                  {l}
                </div>
                <div
                  style={{
                    fontFamily: F.serif,
                    fontSize: 28,
                    fontWeight: 300,
                    letterSpacing: '-0.03em',
                    marginTop: 4,
                    color: T.text,
                  }}
                >
                  {v}
                </div>
              </div>
            ))}
          </div>
        </div>

        <div
          style={{
            border: `1px solid ${T.text}`,
            background: T.cardBg,
            position: 'relative',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'center',
            alignItems: 'center',
            gap: 28,
            padding: 40,
          }}
        >
          <div
            style={{
              position: 'relative',
              width: 220,
              height: 220,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Diamond size={220} color={T.ruleSoft} style={{ position: 'absolute' }} />
            <Diamond size={150} color={T.rule} style={{ position: 'absolute' }} />
            <Diamond size={84} color={T.accent} style={{ position: 'absolute' }} />
          </div>
          <div
            style={{
              textAlign: 'center',
              fontFamily: F.serif,
              fontStyle: 'italic',
              fontWeight: 300,
              fontSize: 24,
              letterSpacing: '-0.02em',
              color: T.text,
              lineHeight: 1.25,
              maxWidth: 320,
            }}
          >
            "A credit score is the only collateral that compounds."
          </div>
          <div
            style={{
              fontFamily: F.mono,
              fontSize: 10,
              color: T.stone,
              letterSpacing: '0.14em',
              textTransform: 'uppercase',
            }}
          >
            UNRUGD · est. MMXXVI
          </div>
        </div>
      </div>
    </Chrome>
  );
}
