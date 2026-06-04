import { useNavigate } from 'react-router-dom';
import { T, F, type LoanStatus } from '@/tokens';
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
import { ALL_LOANS, FEATURED_LOAN, LATE_LOAN, REPUTATION } from '@/data/fixtures';

export function DashboardScreen() {
  const nav = useNavigate();
  return (
    <Chrome tab="UNRUGD — your loans" url="unrugd.xyz/loans" navActive="loans">
      <div
        style={{
          padding: '20px 48px 16px',
          display: 'flex',
          flexDirection: 'column',
          gap: 18,
          position: 'relative',
        }}
      >
        <div style={{ display: 'grid', gridTemplateColumns: '1.6fr 1fr', gap: 26 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <SectionOpener label="Active loans · 2" />

            <div style={{ border: `1px solid ${T.text}`, padding: 18, background: T.cardBg }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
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
                    №{FEATURED_LOAN.id} · {FEATURED_LOAN.label}
                  </div>
                  <div
                    style={{
                      fontFamily: F.serif,
                      fontSize: 44,
                      fontWeight: 300,
                      letterSpacing: '-0.04em',
                      lineHeight: 1,
                      marginTop: 4,
                      color: T.text,
                    }}
                  >
                    ${FEATURED_LOAN.principal.toLocaleString()}
                  </div>
                </div>
                <StatusBadge status="on-track" />
              </div>
              <div
                style={{
                  marginTop: 14,
                  display: 'grid',
                  gridTemplateColumns: 'repeat(4, 1fr)',
                  gap: 18,
                }}
              >
                <Stat label="paid" value={`$${FEATURED_LOAN.paidAmount.toLocaleString()}`} sub={`${FEATURED_LOAN.paymentsMade} of ${FEATURED_LOAN.paymentsTotal}`} />
                <Stat label="remaining" value={`$${FEATURED_LOAN.remaining.toLocaleString()}`} />
                <Stat label="next" value="Jun 16" sub={`$${FEATURED_LOAN.monthlyPayment.toFixed(2)}`} />
                <Stat label="rate" value={`${FEATURED_LOAN.rate}%`} sub="fixed" />
              </div>
              <div style={{ marginTop: 14 }}>
                <ProgressDiamonds total={FEATURED_LOAN.paymentsTotal} paid={FEATURED_LOAN.paymentsMade} />
              </div>
              <div style={{ marginTop: 16 }}>
                <PrimaryBtn onClick={() => nav(`/loans/${FEATURED_LOAN.id}/pay`)}>Pay now</PrimaryBtn>
              </div>
            </div>

            <div
              style={{
                border: `1px solid ${T.alert}`,
                padding: 14,
                background: T.cardBg,
                display: 'grid',
                gridTemplateColumns: '1.4fr 1fr 1fr auto',
                gap: 14,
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
                  №{LATE_LOAN.id} · {LATE_LOAN.label}
                </div>
                <div
                  style={{
                    fontFamily: F.serif,
                    fontSize: 24,
                    fontWeight: 300,
                    letterSpacing: '-0.03em',
                    lineHeight: 1,
                    marginTop: 4,
                    color: T.text,
                  }}
                >
                  ${LATE_LOAN.principal.toLocaleString()}
                </div>
                <div style={{ marginTop: 6 }}>
                  <StatusBadge status="late" sub="4 days" size="sm" />
                </div>
              </div>
              <Stat label="overdue" value={`$${LATE_LOAN.overdueAmount}`} sub={`${LATE_LOAN.overdueMissedDate} missed`} />
              <Stat label="grace" value={`${LATE_LOAN.graceRemainingDays} days`} sub="rep untouched" />
              <PrimaryBtn onClick={() => nav(`/loans/${LATE_LOAN.id}/pay`)}>Pay overdue</PrimaryBtn>
            </div>
          </div>

          <div style={{ border: `1px solid ${T.rule}`, padding: 18 }}>
            <SectionOpener label="Your reputation" />
            <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginTop: 10 }}>
              <span
                style={{
                  fontFamily: F.serif,
                  fontSize: 48,
                  fontWeight: 300,
                  letterSpacing: '-0.04em',
                  lineHeight: 1,
                  color: T.text,
                }}
              >
                {REPUTATION.score}
              </span>
              <span style={{ fontFamily: F.mono, fontSize: 11, color: T.stone, letterSpacing: '0.04em' }}>
                ↑ {REPUTATION.delta30d} / 30d
              </span>
            </div>
            <div
              style={{
                marginTop: 12,
                height: 4,
                background: T.ruleSoft,
                border: `1px solid ${T.rule}`,
              }}
            >
              <div style={{ height: '100%', width: '85%', background: T.text }} />
            </div>
            <div style={{ marginTop: 8, fontFamily: F.mono, fontSize: 10, color: T.stone, letterSpacing: '0.04em' }}>
              {REPUTATION.nextTierThreshold - REPUTATION.score} to score {REPUTATION.nextTierThreshold} · rate drops to{' '}
              {REPUTATION.nextTierRate}%
            </div>
            <div style={{ height: 1, background: T.ruleSoft, margin: '14px 0' }} />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <KV label="On-time payments" value={`${REPUTATION.onTimeCount} / ${REPUTATION.onTimeTotal}`} />
              <KV label="Sources connected" value={`${REPUTATION.sourcesConnected} of ${REPUTATION.sourcesTotal}`} />
              <KV label="Wallet age" value="4y 2mo" />
            </div>
            <div style={{ marginTop: 14 }}>
              <GhostBtn style={{ width: '100%', justifyContent: 'center', display: 'flex' }}>
                Add another source
              </GhostBtn>
            </div>
          </div>
        </div>

        <div>
          <SectionOpener label="All loans" />
          <div style={{ display: 'flex', flexDirection: 'column', marginTop: 8 }}>
            {ALL_LOANS.map((l) => {
              const sub: string | undefined =
                l.status === 'late' ? '4 days' : l.status === 'default' ? l.defaultedOn : undefined;
              return (
                <div
                  key={l.id}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '90px 1.4fr 1fr 70px 70px 160px',
                    padding: '9px 0',
                    borderBottom: `1px solid ${T.ruleSoft}`,
                    fontSize: 13,
                    alignItems: 'center',
                    fontFamily: F.text,
                  }}
                >
                  <span style={{ fontFamily: F.mono, fontSize: 11, color: T.stone }}>№{l.id}</span>
                  <span style={{ color: T.text }}>{l.label}</span>
                  <span style={{ fontFamily: F.serif, fontSize: 18, fontWeight: 300, color: T.text }}>
                    ${l.principal.toLocaleString()}
                  </span>
                  <span style={{ color: T.stone, fontFamily: F.mono, fontSize: 11 }}>
                    {l.termMonths >= 12 ? `${l.termMonths}mo` : `${l.termMonths * 30}d`}
                  </span>
                  <span style={{ color: T.stone, fontFamily: F.mono, fontSize: 11 }}>{l.rate}%</span>
                  <span style={{ justifySelf: 'end' }}>
                    <StatusBadge status={l.status as LoanStatus} sub={sub ?? null} size="sm" />
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </Chrome>
  );
}
