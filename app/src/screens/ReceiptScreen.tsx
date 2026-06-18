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
import { FEATURED_LOAN, NEXT_PAYMENT, WALLET } from '@/data/fixtures';
import type { Loan } from '@/data/types';
import { fetchRawLoanByDisplayId, toLoan, type RawLoan } from '@/data/loans';
import { getLatePayments } from '@/data/loanClientStore';
import { computeSchedule } from '@/data/loanSchedule';
import { useAztec } from '@/aztec/AztecProvider';

const fmtUsd = (n: number) =>
  n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function ReceiptScreen() {
  const nav = useNavigate();
  const { loanId } = useParams<{ loanId: string }>();
  const id = loanId ?? FEATURED_LOAN.id;
  const { accounts, lending } = useAztec();

  // Re-read the (still-active, post-payment) loan from chain. PXE note discovery can lag the repay
  // tx, so retry briefly; falls back to fixtures if there's no on-chain loan behind this route.
  const [raw, setRaw] = useState<RawLoan | null>(null);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      for (let i = 0; i < 6 && !cancelled; i++) {
        const r = await fetchRawLoanByDisplayId(lending, accounts.borrower.address, id).catch(() => null);
        if (r && !cancelled) {
          setRaw(r);
          return;
        }
        await sleep(1000);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [lending, accounts, id]);

  const loan: Loan | null = raw ? toLoan(raw) : null;
  // The payment just made is a regular installment (the final one routes to /closed, not here).
  const sched = raw
    ? computeSchedule({ principal: raw.principal, aprInBps: raw.aprInBps, durationSecs: raw.durationSecs, freqSecs: raw.freqSecs })
    : null;
  const amountPaid = sched ? Number(sched.repaymentAmount) : NEXT_PAYMENT.amount;
  const principalPaid = sched ? Number(sched.principalPerRepayment) : NEXT_PAYMENT.principal;
  const interestPaid = Math.max(0, amountPaid - principalPaid);
  const [dollars, cents] = fmtUsd(amountPaid).split('.');

  const remaining = loan ? loan.remaining : 9519.8;
  const paymentsMade = loan ? loan.paymentsMade : 4;
  const paymentsTotal = loan ? loan.paymentsTotal : FEATURED_LOAN.paymentsTotal;
  const paidAmount = loan ? loan.paidAmount : 2980;
  const rate = loan ? loan.rate : FEATURED_LOAN.rate;
  const monthly = loan ? loan.monthlyPayment : FEATURED_LOAN.monthlyPayment;
  const nextDue = loan ? loan.nextDueDate : 'Jul 16';

  return (
    <Chrome tab="UNRUGD — payment received" url={`unrugd.xyz/loans/${id}/pay/done`} navActive="loans">
      <div
        style={{
          padding: '24px 48px 18px',
          display: 'flex',
          flexDirection: 'column',
          gap: 18,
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
            <Diamond size={9} color={T.accent2} /> Payment posted · 14:32 UTC · Tx 0x4a7b…1de2
          </div>
          <h1
            style={{
              fontFamily: F.serif,
              fontWeight: 300,
              color: T.text,
              fontSize: 88,
              lineHeight: 0.92,
              letterSpacing: '-0.045em',
              margin: '8px 0 0',
            }}
          >
            Paid.
          </h1>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <SectionOpener label={`Loan №${id} · After this payment`}>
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
                ${remaining.toLocaleString()}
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
                <ProgressDiamonds total={paymentsTotal} paid={paymentsMade} lateIndices={getLatePayments(loan?.loanIdHex)} />
              </div>
            </div>
            <Stat label="paid" value={`$${paidAmount.toLocaleString()}`} sub={`${paymentsMade} of ${paymentsTotal}`} />
            <Stat label="monthly" value={`$${fmtUsd(monthly)}`} />
            <Stat label="rate" value={`${rate}%`} sub="fixed" />
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 18 }}>
          <div
            style={{
              border: `1px solid ${T.rule}`,
              padding: '18px 22px',
              background: T.cardBg,
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            <SectionOpener label="Receipt" />
            <div
              style={{
                fontFamily: F.serif,
                fontWeight: 300,
                fontSize: 56,
                letterSpacing: '-0.04em',
                lineHeight: 0.9,
                marginTop: 10,
                color: T.text,
              }}
            >
              ${dollars}<span style={{ fontSize: 32, letterSpacing: '-0.03em' }}>.{cents}</span>
            </div>
            <div
              style={{
                fontFamily: F.mono,
                fontSize: 11,
                color: T.stone,
                letterSpacing: '0.06em',
                marginTop: 4,
              }}
            >
              USDC · posted Jun 16, 14:32
            </div>
            <div style={{ height: 1, background: T.ruleSoft, margin: '12px 0' }} />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <KV label="Principal" value={`$${fmtUsd(principalPaid)}`} />
              <KV label="Interest" value={`$${fmtUsd(interestPaid)}`} />
              <KV label="Fee" value="$0.00" />
              <KV label="From" value={WALLET.borrower} />
            </div>
            <div style={{ marginTop: 14 }}>
              <GhostBtn style={{ width: '100%', justifyContent: 'center', display: 'flex' }}>
                Download receipt
              </GhostBtn>
            </div>
          </div>

          <div
            style={{
              border: `1px solid ${T.text}`,
              padding: '18px 22px',
              background: T.btnBg,
              color: T.btnFg,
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
                  color: T.btnFg,
                  letterSpacing: '0.14em',
                  textTransform: 'uppercase',
                  opacity: 0.75,
                }}
              >
                Next payment
              </span>
              <div style={{ flex: 1, height: 1, background: T.btnFg, opacity: 0.18 }} />
            </div>
            <div
              style={{
                fontFamily: F.serif,
                fontWeight: 300,
                fontSize: 56,
                letterSpacing: '-0.04em',
                lineHeight: 0.9,
                marginTop: 10,
              }}
            >
              {nextDue ? nextDue.split(',')[0] : 'Jul 16'}
            </div>
            <div
              style={{
                fontFamily: F.serif,
                fontSize: 28,
                fontWeight: 300,
                letterSpacing: '-0.03em',
                marginTop: 4,
              }}
            >
              ${fmtUsd(monthly)}
            </div>
            <div style={{ height: 1, background: T.btnFg, opacity: 0.25, margin: '12px 0' }} />
            <div style={{ fontSize: 12, lineHeight: 1.45, fontFamily: F.text, opacity: 0.85 }}>
              Auto-debits from your wallet. We'll remind you the day before.
            </div>
            <div style={{ marginTop: 14, display: 'flex', gap: 8 }}>
              <button
                onClick={() => nav('/loans')}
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
                Back to loans
              </button>
            </div>
          </div>
        </div>
      </div>
    </Chrome>
  );
}
