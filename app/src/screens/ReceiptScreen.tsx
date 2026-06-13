import { useEffect, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { T, F, type LoanStatus } from '@/tokens';
import {
  Chrome,
  Diamond,
  GhostBtn,
  KV,
  ProgressDiamonds,
  SectionOpener,
  Skeleton,
  Stat,
  StatusBadge,
} from '@/components';
import type { Loan, PaymentReceiptState } from '@/data/types';
import { fetchLoanById, fmtAddr } from '@/data/loans';
import { fetchRepaymentReceipts, type RawReceipt } from '@/data/reputation';
import { computeSchedule, paymentSplit } from '@/data/loanSchedule';
import { baseUnitsToUsd } from '@/data/money';
import { FEATURED_LOAN } from '@/data/fixtures';
import { useAztec } from '@/aztec/AztecProvider';

// 30-day "month", matching the cadence math in loans.ts.
const MONTH_SECS = 2_592_000;

const fmtDay = (ms: number): string =>
  new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

// Map a RepaymentReceipt — what the FINAL repay() leaves behind once the LoanNote is consumed —
// into the fully-repaid Loan view: remaining $0, payments N of N, no next due. Receipts carry no
// starting timestamp, so the covered-date comes from the nav state when available.
function settledFromReceipt(r: RawReceipt, id: string, paid: PaymentReceiptState | null): Loan {
  const sched = computeSchedule({
    principal: r.principal,
    aprInBps: r.aprInBps,
    durationSecs: r.durationSecs,
    freqSecs: r.freqSecs,
  });
  const n = Number(sched.numberOfPayments);
  const finalSplit =
    n > 0 ? paymentSplit(r.principal, sched, BigInt(n)) : { due: 0n, principalPortion: 0n };
  // Schedule runs on raw base-unit principal; display figures are ÷10^4 (baseUnitsToUsd).
  const principal = baseUnitsToUsd(r.principal);
  return {
    id,
    label: 'Repaid loan',
    principal,
    remaining: 0,
    paidAmount: principal,
    rate: Number(r.aprInBps) / 100,
    termMonths: Math.max(1, Math.round(Number(r.durationSecs) / MONTH_SECS)),
    monthlyPayment: baseUnitsToUsd(sched.payment),
    paymentsMade: n,
    paymentsTotal: n,
    nextDueDate: '',
    finalPaymentDate: paid?.dueDate ?? '',
    status: 'paid',
    nextPaymentPrincipal: 0,
    nextPaymentInterest: 0,
    lastPaymentPrincipal: baseUnitsToUsd(finalSplit.principalPortion),
    lastPaymentInterest: baseUnitsToUsd(finalSplit.due - finalSplit.principalPortion),
    lastDueDate: paid?.dueDate ?? '',
  };
}

export function ReceiptScreen() {
  const nav = useNavigate();
  const { loanId } = useParams<{ loanId: string }>();
  const id = loanId ?? FEATURED_LOAN.id;
  const { accounts, lending } = useAztec();
  // Exact figures of the payment just made (incl. the real tx hash), handed over by the pay screen.
  const paid = (useLocation().state ?? null) as PaymentReceiptState | null;

  // The CURRENT loan state. The repay tx has already MINED by the time this screen renders (the pay
  // screen awaits the mined receipt before navigating), so a fresh read returns the POST-payment
  // note: paymentsMade incremented, remaining reduced, next-payment fields describing the FOLLOWING
  // payment. After the FINAL payment the note is replaced by a RepaymentReceipt, so a null loan read
  // plus a receipt means "settled".
  const [loan, setLoan] = useState<Loan | null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let cancelled = false;
    const owner = accounts.borrower.address;
    (async () => {
      try {
        const l = await fetchLoanById(lending, owner, id);
        if (cancelled) return;
        if (l) {
          setLoan(l);
          return;
        }
      } catch (e) {
        console.warn('receipt: loan read failed', e);
      }
      try {
        const receipts = await fetchRepaymentReceipts(lending, owner);
        if (cancelled || receipts.length === 0) return;
        // Receipts carry no loan_id, so match on the pre-payment principal from the nav state,
        // falling back to the newest receipt (the one the final payment just minted).
        const match =
          (paid && receipts.find((r) => Number(r.principal) === paid.loanPrincipal)) ??
          receipts[receipts.length - 1];
        setLoan(settledFromReceipt(match, id, paid));
      } catch (e) {
        console.warn('receipt: repayment receipts read failed', e);
      }
    })().finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [lending, accounts, id, paid]);

  // No fixture stand-in: while the read is in flight the loan-derived figures show a skeleton (see
  // `loading` below), and afterwards live values or an honest '—'. The exact payment just made comes
  // from the nav state (`paid`), so the headline figures are correct immediately regardless.
  const L = loan;
  const money = (v: number | null | undefined) => (v == null ? '—' : `$${v.toLocaleString()}`);

  // The payment JUST MADE. Nav state is exact; on a refresh/deep link reconstruct it from the
  // post-tx note (the just-made payment = payment number `paymentsMade`, 1-based — the note's
  // last-payment fields).
  const paidPrincipal = paid?.principal ?? loan?.lastPaymentPrincipal ?? null;
  const paidInterest = paid?.interest ?? loan?.lastPaymentInterest ?? null;
  const paidAmount =
    paid?.amount ?? (paidPrincipal !== null && paidInterest !== null ? paidPrincipal + paidInterest : null);
  const [paidWhole, paidCents] = (paidAmount ?? 0).toFixed(2).split('.');
  const postedDate = paid ? fmtDay(paid.postedAtMs) : loan?.lastDueDate || '—';
  const postedTime = paid ? `${new Date(paid.postedAtMs).toISOString().slice(11, 16)} UTC` : null;
  const txShort = paid?.txHash ? fmtAddr(paid.txHash) : null;
  const borrowerAddr = fmtAddr(accounts.borrower.address.toString());

  // "After this payment" = the post-tx loan state read directly (NOT pre-payment projections —
  // those would double-count the payment).
  const paymentsMade = L?.paymentsMade ?? 0;
  const paymentsTotal = L?.paymentsTotal ?? 0;

  // The NEXT payment: the post-tx note's upcoming split (exact, covers an off-installment final
  // payment), falling back to the fixed installment.
  const settledAfter = L !== null && paymentsTotal > 0 && paymentsMade >= paymentsTotal;
  const nextDue = L && !settledAfter ? (L.nextDueDate || '').split(',')[0] : '';
  const nextAmount =
    L && !settledAfter
      ? (L.nextPaymentPrincipal ?? 0) + (L.nextPaymentInterest ?? 0) || L.monthlyPayment
      : null;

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
            <Diamond size={9} color={T.accent2} /> Payment posted
            {postedTime ? ` · ${postedTime}` : ''}
            {txShort ? ` · Tx ${txShort}` : ''}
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
          <SectionOpener label={`Loan №${L?.id ?? id} · After this payment`}>
            {L && <StatusBadge status={L.status as LoanStatus} />}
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
                {loading ? <Skeleton width={110} height={34} /> : money(L?.remaining)}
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
                <ProgressDiamonds total={paymentsTotal} paid={paymentsMade} />
              </div>
            </div>
            <Stat
              label="paid"
              value={money(L?.paidAmount)}
              sub={L ? `${paymentsMade} of ${paymentsTotal}` : '—'}
            />
            <Stat label="monthly" value={money(L?.monthlyPayment)} />
            <Stat label="rate" value={L ? `${L.rate}%` : '—'} sub="fixed" />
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
              {paidAmount === null ? (
                '—'
              ) : (
                <>
                  ${paidWhole}
                  <span style={{ fontSize: 32, letterSpacing: '-0.03em' }}>.{paidCents}</span>
                </>
              )}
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
              USDC · posted {postedDate}
            </div>
            <div style={{ height: 1, background: T.ruleSoft, margin: '12px 0' }} />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <KV label="Principal" value={paidPrincipal === null ? '—' : `$${paidPrincipal.toFixed(2)}`} />
              <KV label="Interest" value={paidInterest === null ? '—' : `$${paidInterest.toFixed(2)}`} />
              <KV label="Fee" value="$0.00" />
              <KV label="From" value={borrowerAddr} />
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
              {settledAfter ? 'Settled' : nextDue || '—'}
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
              {settledAfter ? 'Loan fully repaid' : money(nextAmount)}
            </div>
            <div style={{ height: 1, background: T.btnFg, opacity: 0.25, margin: '12px 0' }} />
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
