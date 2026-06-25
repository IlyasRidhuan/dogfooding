import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { T, F } from '@/tokens';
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
import { completionSummary, fetchReceiptByDisplayId, type CompletionSummary } from '@/data/loans';
import { getLatePayments } from '@/data/loanClientStore';
import { useAztec } from '@/aztec/AztecProvider';

const fmtUsd = (n: number) =>
  n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function P3LoanComplete() {
  const nav = useNavigate();
  const { loanId } = useParams<{ loanId: string }>();
  const id = loanId ?? 'L-0182';
  const { accounts, lending } = useAztec();

  // Read the RepaymentReceipt minted on payoff (a receipt exists iff the loan is closed). PXE note
  // discovery can lag the closing tx, so retry briefly; falls back to fixtures if none is found.
  const [summary, setSummary] = useState<CompletionSummary | null>(null);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      for (let i = 0; i < 6 && !cancelled; i++) {
        const r = await fetchReceiptByDisplayId(lending, accounts.borrower.address, id).catch(() => null);
        if (r && !cancelled) {
          setSummary(completionSummary(r));
          return;
        }
        await sleep(1000);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [lending, accounts, id]);

  const label = summary ? summary.label : 'Studio runway, Q3';
  const paymentsTotal = summary ? summary.paymentsTotal : 18;
  const totalPaid = summary ? summary.totalPaid : 13413.6;
  const totalInterest = summary ? summary.totalInterest : 913.6;
  const termMonths = summary ? summary.termMonths : 18;
  const lastPayment = summary ? summary.lastPayment : 745.2;
  const rate = summary ? summary.rate : 7.2;

  // Reputation impact (the rep-contract call is stubbed). A clean payoff earns the full increase; a
  // cured one (a payment was late but cured in time) earns less. Base score is a fixture; the delta
  // reflects the cured penalty.
  const wasCured = summary?.wasCured ?? false;
  const repDelta = wasCured ? 12 : 39;
  const repScore = 724 + repDelta;
  const onTime = wasCured ? `${Math.max(0, paymentsTotal - 1)} / ${paymentsTotal}` : `${paymentsTotal} / ${paymentsTotal}`;

  return (
    <Chrome tab="UNRUGD — loan paid off" url={`unrugd.xyz/loans/${id}/closed`} navActive="loans">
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
          <SectionOpener label={`Loan №${id} · ${label}`}>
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
                <ProgressDiamonds total={paymentsTotal} paid={paymentsTotal} lateIndices={getLatePayments(summary?.loanIdHex)} />
              </div>
            </div>
            <Stat label="paid" value={`$${Math.round(totalPaid).toLocaleString()}`} sub={`${paymentsTotal} of ${paymentsTotal}`} />
            <Stat label="term" value={`${termMonths} mo`} sub="on time" />
            <Stat label="rate" value={`${rate}%`} sub="fixed" />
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
              ${fmtUsd(lastPayment)}
            </div>
            <div style={{ height: 1, background: T.ruleSoft, margin: '12px 0' }} />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              <KV label="Total paid" value={`$${fmtUsd(totalPaid)}`} />
              <KV label="Total interest" value={`$${fmtUsd(totalInterest)}`} />
              <KV label="Term" value={`${termMonths} mo · on time`} />
              <KV label="Late / missed" value="0" />
            </div>
            <div style={{ marginTop: 12 }}>
              <GhostBtn style={{ width: '100%', justifyContent: 'center', display: 'flex' }}>
                Download final receipt
              </GhostBtn>
            </div>
          </div>

          <div style={{ border: `1px solid ${T.rule}`, padding: 18, display: 'flex', flexDirection: 'column' }}>
            <SectionOpener label="Reputation" />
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
                {repScore}
              </span>
              <span style={{ fontFamily: F.mono, fontSize: 11, color: T.accent, letterSpacing: '0.04em' }}>↑ {repDelta}</span>
            </div>
            {wasCured && (
              <div style={{ fontFamily: F.mono, fontSize: 10, color: T.alert, letterSpacing: '0.04em', marginTop: 6 }}>
                reduced · a payment was late (cured in time)
              </div>
            )}
            <div style={{ height: 1, background: T.ruleSoft, margin: '12px 0' }} />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              {/* The score/delta come from the (stubbed) reputation impact: a cured loan earns less
                  than a clean payoff. The base score + the lower KVs are still seeded figures until
                  repay calls the reputation contract (see the contract's repay final-branch TODO). */}
              <KV label="On-time payments" value={onTime} />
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
