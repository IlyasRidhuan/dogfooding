import { useNavigate, useParams } from 'react-router-dom';
import { T, F } from '@/tokens';
import {
  Chrome,
  GhostBtn,
  KV,
  PrimaryBtn,
  ProgressDiamonds,
  SectionOpener,
  Stat,
  StatusBadge,
} from '@/components';
import { FEATURED_LOAN, NEXT_PAYMENT, WALLET } from '@/data/fixtures';

export function PayScreen() {
  const nav = useNavigate();
  const { loanId } = useParams<{ loanId: string }>();
  const id = loanId ?? FEATURED_LOAN.id;
  return (
    <Chrome tab="UNRUGD — make a payment" url={`unrugd.xyz/loans/${id}/pay`} navActive="loans">
      <div
        style={{
          padding: '22px 48px 18px',
          display: 'flex',
          flexDirection: 'column',
          gap: 18,
          position: 'relative',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end' }}>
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
              Loans / №{id} / Pay
            </div>
            <h1
              style={{
                fontFamily: F.serif,
                fontWeight: 300,
                color: T.text,
                fontSize: 52,
                lineHeight: 0.95,
                letterSpacing: '-0.035em',
                margin: '6px 0 0',
              }}
            >
              June payment.
            </h1>
          </div>
          <div
            style={{
              textAlign: 'right',
              fontFamily: F.text,
              fontSize: 12,
              color: T.stone,
              lineHeight: 1.45,
            }}
          >
            <span
              style={{
                fontFamily: F.mono,
                fontSize: 10,
                color: T.stone,
                letterSpacing: '0.10em',
                textTransform: 'uppercase',
              }}
            >
              from wallet
            </span>
            <br />
            <span style={{ fontFamily: F.mono, fontSize: 12, color: T.text, letterSpacing: '0.02em' }}>
              {WALLET.borrower}
            </span>
            <br />
            <span style={{ color: T.text }}>${WALLET.balance.toLocaleString()} USDC available</span>
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <SectionOpener label={`Loan №${FEATURED_LOAN.id} · ${FEATURED_LOAN.label}`}>
            <StatusBadge status="on-track" />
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
                ${FEATURED_LOAN.remaining.toLocaleString()}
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
                <ProgressDiamonds />
              </div>
            </div>
            <Stat label="paid" value="$2,235" sub="3 of 18" />
            <Stat label="monthly" value="$745.20" />
            <Stat label="rate" value="7.2%" sub="fixed" />
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1.5fr 1fr', gap: 22 }}>
          <div
            style={{
              border: `1px solid ${T.text}`,
              padding: '20px 24px 18px',
              background: T.cardBg,
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            <SectionOpener label="Tender of payment" />
            <div style={{ marginTop: 12 }}>
              <div
                style={{
                  fontFamily: F.mono,
                  fontSize: 10,
                  color: T.stone,
                  letterSpacing: '0.10em',
                  textTransform: 'uppercase',
                }}
              >
                you're paying
              </div>
              <div
                style={{
                  fontFamily: F.serif,
                  fontSize: 96,
                  fontWeight: 300,
                  letterSpacing: '-0.05em',
                  lineHeight: 0.85,
                  marginTop: 2,
                  color: T.text,
                }}
              >
                $745<span style={{ fontSize: 54, letterSpacing: '-0.03em' }}>.20</span>
              </div>
              <div
                style={{
                  fontFamily: F.mono,
                  fontSize: 11,
                  color: T.stone,
                  letterSpacing: '0.06em',
                  marginTop: 6,
                }}
              >
                USDC · due Jun 16, 2026
              </div>
            </div>
            <div style={{ height: 1, background: T.rule, margin: '14px 0' }} />
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '130px 1fr',
                rowGap: 7,
                columnGap: 24,
                fontSize: 13,
                fontFamily: F.text,
              }}
            >
              <span style={{ color: T.stone }}>Principal</span>
              <span style={{ fontFamily: F.mono, fontSize: 13, color: T.text }}>${NEXT_PAYMENT.principal.toFixed(2)}</span>
              <span style={{ color: T.stone }}>Interest</span>
              <span style={{ fontFamily: F.mono, fontSize: 13, color: T.text }}>${NEXT_PAYMENT.interest.toFixed(2)}</span>
              <span style={{ color: T.stone }}>
                Network fee
                <sup style={{ fontFamily: F.mono, fontSize: 9, color: T.accent2, marginLeft: 2 }}>1</sup>
              </span>
              <span style={{ fontFamily: F.mono, fontSize: 13, color: T.text }}>$0.00</span>
              <span style={{ color: T.stone }}>From</span>
              <span style={{ fontFamily: F.mono, fontSize: 12, color: T.text }}>{WALLET.borrower}</span>
              <span style={{ color: T.stone }}>
                Posted
                <sup style={{ fontFamily: F.mono, fontSize: 9, color: T.accent2, marginLeft: 2 }}>2</sup>
              </span>
              <span style={{ color: T.text }}>within 30 seconds, privately</span>
            </div>
            <div style={{ marginTop: 18, display: 'flex', gap: 8 }}>
              <PrimaryBtn onClick={() => nav(`/loans/${id}/pay/done`)}>Sign with wallet</PrimaryBtn>
              <GhostBtn onClick={() => nav('/loans')}>Cancel</GhostBtn>
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <SectionOpener label="After this payment" />
            <div
              style={{
                border: `1px solid ${T.rule}`,
                padding: 16,
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <KV label="Remaining" value={`$${NEXT_PAYMENT.afterRemaining.toLocaleString()}`} big />
              <KV
                label="Payments left"
                value={`${NEXT_PAYMENT.afterPaymentsLeft} of ${NEXT_PAYMENT.afterPaymentsTotal}`}
              />
              <KV label="Next due" value={NEXT_PAYMENT.afterNextDue} />
              <KV label="Final payment" value={NEXT_PAYMENT.afterFinal} />
            </div>
            <div
              style={{
                borderTop: `1px solid ${T.ruleSoft}`,
                paddingTop: 10,
                fontFamily: F.text,
                fontSize: 11,
                color: T.stone,
                lineHeight: 1.5,
              }}
            >
              <div style={{ marginBottom: 4 }}>
                <sup style={{ fontFamily: F.mono, fontSize: 9, color: T.accent2, marginRight: 4 }}>1</sup>
                Network fees covered by UNRUGD through 2026.
              </div>
              <div>
                <sup style={{ fontFamily: F.mono, fontSize: 9, color: T.accent2, marginRight: 4 }}>2</sup>
                Counts toward your on-time payment record.
              </div>
            </div>
          </div>
        </div>
      </div>
    </Chrome>
  );
}
