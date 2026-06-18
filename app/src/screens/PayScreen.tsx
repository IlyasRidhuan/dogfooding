import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { T, F } from '@/tokens';
import {
  Chrome,
  GhostBtn,
  KV,
  PrimaryBtn,
  ProgressDiamonds,
  ProvingModal,
  SectionOpener,
  Stat,
  StatusBadge,
} from '@/components';
import { FEATURED_LOAN, NEXT_PAYMENT, WALLET } from '@/data/fixtures';
import type { Loan, LoanStatus } from '@/data/types';
import {
  fetchLoanStatus,
  fetchRawLoanByDisplayId,
  LoanStatusCode,
  nextPayment,
  toLoan,
  type NextPayment,
  type RawLoan,
} from '@/data/loans';
import { useAztec } from '@/aztec/AztecProvider';
import { useProvingFlow } from '@/aztec/useProvingFlow';
import { balanceOfPrivate } from '@/data/pool';
import { getLatePayments, markPaymentLate } from '@/data/loanClientStore';
import { Fr } from '@aztec/aztec.js/fields';

const PROFILE_OPTS = { profileMode: 'full', skipProofGeneration: true } as const;

const fmtUsd = (n: number) =>
  n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// Display fallback when this route has no on-chain loan behind it (keeps the screen standalone).
const FIXTURE_NEXT: NextPayment = {
  amount: NEXT_PAYMENT.amount,
  principal: NEXT_PAYMENT.principal,
  interest: NEXT_PAYMENT.interest,
  isFinal: false,
  afterRemaining: NEXT_PAYMENT.afterRemaining,
  afterPaymentsLeft: NEXT_PAYMENT.afterPaymentsLeft,
  paymentsTotal: NEXT_PAYMENT.afterPaymentsTotal,
  afterNextDue: NEXT_PAYMENT.afterNextDue,
  finalPaymentDate: NEXT_PAYMENT.afterFinal,
};

export function PayScreen() {
  const nav = useNavigate();
  const { loanId } = useParams<{ loanId: string }>();
  const id = loanId ?? FEATURED_LOAN.id;
  const { accounts, lending, token } = useAztec();
  const { state: proving, run: runProving, close: closeProving } = useProvingFlow();

  // The on-chain loan behind this route (null = none found -> fixture/demo mode) + its public status.
  const [raw, setRaw] = useState<RawLoan | null>(null);
  const [pub, setPub] = useState<number | null>(null); // public LoanStatusCode
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const r = await fetchRawLoanByDisplayId(lending, accounts.borrower.address, id).catch((e) => {
        console.warn('[pay] failed to read loan:', (e as Error).message);
        return null;
      });
      if (cancelled) return;
      setRaw(r);
      if (r) {
        // LATE/DEFAULT live only in the public map; best-effort (null on a read error).
        const ps = await fetchLoanStatus(lending, accounts.borrower.address, r.loanIdHex).catch(() => null);
        if (!cancelled) setPub(ps);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [lending, accounts, id]);

  // The borrower's real private USDC balance (null while loading / on error -> fixture fallback).
  const [walletBalance, setWalletBalance] = useState<number | null>(null);
  useEffect(() => {
    let cancelled = false;
    balanceOfPrivate(token, accounts.borrower.address)
      .then((b) => !cancelled && setWalletBalance(Number(b)))
      .catch((e) => {
        console.warn('[pay] failed to read wallet balance:', (e as Error).message);
        if (!cancelled) setWalletBalance(null);
      });
    return () => {
      cancelled = true;
    };
  }, [token, accounts]);

  // Real figures when we have the loan note, else the seeded fixtures so the screen still renders.
  const loan: Loan = raw ? toLoan(raw) : FEATURED_LOAN;
  const np: NextPayment = raw ? nextPayment(raw) : FIXTURE_NEXT;
  const [dollars, cents] = fmtUsd(np.amount).split('.');

  // Default flow: a defaulted loan can't be repaid (the contract rejects it); a late loan is cured
  // by paying (the contract flips LATE -> CURED on the next repayment).
  const isDefault = pub === LoanStatusCode.DEFAULT;
  const isLate = pub === LoanStatusCode.LATE;
  // Badge follows the public status: only LATE shows "late"; CURED / GOOD_STANDING are back on track
  // (a just-cured loan's next payment isn't late). Fall back to the loan's mapped status only when
  // there's no on-chain read (fixtures / read error) — pub === null.
  const badgeStatus: LoanStatus = isDefault
    ? 'default'
    : isLate
      ? 'late'
      : pub === null && loan.status === 'late'
        ? 'late'
        : 'on-track';

  const sendPayment = async () => {
    // A defaulted loan is past the grace period — repaying is blocked (the contract would revert).
    if (isDefault) return;
    // No on-chain loan behind this route: keep the demo navigable.
    if (!raw) {
      nav(`/loans/${id}/pay/done`);
      return;
    }
    const borrower = accounts.borrower.address;
    // `repay` enqueues a nested vault -> token `transfer_private_to_public(borrower, vault, amount,
    // nonce)`. Because the vault (not the borrower) is the caller of that transfer, the token
    // requires a private authwit from the borrower for that exact call. The EmbeddedWallet captures
    // the call-authorization request during its pre-send simulation and generates that authwit
    // automatically, so we only need to pass a fresh nonce. (Contrast DepositScreen, where a *public*
    // authwit must be written on-chain in a separate tx and so is constructed explicitly.)
    const nonce = Fr.random();
    const call = lending.methods.repay(Fr.fromString(raw.loanIdHex), nonce);
    try {
      await runProving(`Paying $${fmtUsd(np.amount)}`, [
        {
          label: np.isFinal ? 'Repay & close loan' : 'Repay loan',
          visibility: 'private', // repay mutates private loan + credit-line notes
          profile: () => call.profile({ ...PROFILE_OPTS, from: borrower }),
          send: () => call.send({ from: borrower }),
        },
      ]);
    } catch {
      // surfaced in the modal; stay on the page
    }
  };

  // On a successful repay, route by outcome. A past-grace loan is *defaulted* by repay rather than
  // paid (the contract takes no payment and doesn't revert), so re-read the status: if it's now
  // DEFAULT, go back to the dashboard (where it shows defaulted) instead of a payment receipt.
  const onProvingClose = () => {
    const done = proving.phase === 'done';
    const final = np.isFinal;
    closeProving();
    if (!done) return;
    if (!raw) {
      nav(`/loans/${id}/pay/done`);
      return;
    }
    void (async () => {
      const ps = await fetchLoanStatus(lending, accounts.borrower.address, raw.loanIdHex).catch(() => null);
      if (ps === LoanStatusCode.DEFAULT) {
        nav('/loans');
        return;
      }
      // This payment just cured a LATE loan, so the installment we paid (index = pre-payment count)
      // was paid late. Record it so the progress diamonds render it grey from here on.
      if (isLate) markPaymentLate(raw.loanIdHex, loan.paymentsMade);
      nav(final ? `/loans/${id}/closed` : `/loans/${id}/pay/done`);
    })();
  };

  return (
    <Chrome tab="UNRUGD — make a payment" url={`unrugd.xyz/loans/${id}/pay`} navActive="loans">
      <ProvingModal {...proving} onClose={onProvingClose} />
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
              {isDefault
                ? 'Loan in default.'
                : isLate
                  ? 'Cure your payment.'
                  : np.isFinal
                    ? 'Final payment.'
                    : 'Make a payment.'}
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
            <span style={{ color: T.text }}>${Number(walletBalance ?? WALLET.balance).toLocaleString('en-US')} USDC available</span>
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <SectionOpener label={`Loan №${loan.id} · ${loan.label}`}>
            <StatusBadge status={badgeStatus} />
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
                ${loan.remaining.toLocaleString()}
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
                <ProgressDiamonds total={loan.paymentsTotal} paid={loan.paymentsMade} lateIndices={getLatePayments(raw?.loanIdHex)} overdue={isLate} />
              </div>
            </div>
            <Stat label="paid" value={`$${loan.paidAmount.toLocaleString()}`} sub={`${loan.paymentsMade} of ${loan.paymentsTotal}`} />
            <Stat label="monthly" value={`$${fmtUsd(loan.monthlyPayment)}`} />
            <Stat label="rate" value={`${loan.rate}%`} sub="fixed" />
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
            <SectionOpener label="Repayment" />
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
                ${dollars}
                <span style={{ fontSize: 54, letterSpacing: '-0.03em' }}>.{cents}</span>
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
                USDC ·{' '}
                {isDefault
                  ? 'loan defaulted · grace period passed'
                  : isLate
                    ? 'overdue · paying now cures the loan'
                    : np.isFinal
                      ? 'final payment · closes the loan'
                      : `due ${loan.nextDueDate || '—'}`}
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
              <span style={{ fontFamily: F.mono, fontSize: 13, color: T.text }}>${fmtUsd(np.principal)}</span>
              <span style={{ color: T.stone }}>Interest</span>
              <span style={{ fontFamily: F.mono, fontSize: 13, color: T.text }}>${fmtUsd(np.interest)}</span>
              <span style={{ color: T.stone }}>
                Network fee
              </span>
              <span style={{ fontFamily: F.mono, fontSize: 13, color: T.text }}>$0.00</span>
              <span style={{ color: T.stone }}>From</span>
              <span style={{ fontFamily: F.mono, fontSize: 12, color: T.text }}>{WALLET.borrower}</span>
            </div>
            {isDefault ? (
              <div
                style={{
                  marginTop: 18,
                  border: `1px solid ${T.alert}`,
                  color: T.alert,
                  padding: '10px 12px',
                  fontFamily: F.text,
                  fontSize: 12,
                  lineHeight: 1.5,
                }}
              >
                This loan is in default — the grace period has passed, so it can no longer be repaid here.
                Defaults stay on your record and lower your reputation.
              </div>
            ) : null}
            <div style={{ marginTop: 18, display: 'flex', gap: 8 }}>
              <PrimaryBtn
                onClick={sendPayment}
                disabled={isDefault}
                style={isDefault ? { opacity: 0.45, cursor: 'not-allowed' } : undefined}
              >
                {isLate ? 'Cure payment' : np.isFinal ? 'Pay & close loan' : 'Send Payment'}
              </PrimaryBtn>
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
              <KV label="Remaining" value={`$${np.afterRemaining.toLocaleString()}`} big />
              <KV
                label="Payments left"
                value={`${np.afterPaymentsLeft} of ${np.paymentsTotal}`}
              />
              <KV label="Next due" value={np.isFinal ? '— closed' : np.afterNextDue || '—'} />
              <KV label="Final payment" value={np.finalPaymentDate || '—'} />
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
              <div>
                <sup style={{ fontFamily: F.mono, fontSize: 9, color: T.accent2, marginRight: 4 }}>1</sup>
                Counts toward your on-time payment record.
              </div>
            </div>
          </div>
        </div>
      </div>
    </Chrome>
  );
}
