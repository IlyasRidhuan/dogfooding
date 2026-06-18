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
import type { Loan } from '@/data/types';
import { fetchRawLoanByDisplayId, nextPayment, toLoan, type NextPayment, type RawLoan } from '@/data/loans';
import { useAztec } from '@/aztec/AztecProvider';
import { useProvingFlow } from '@/aztec/useProvingFlow';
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
  const { accounts, lending } = useAztec();
  const { state: proving, run: runProving, close: closeProving } = useProvingFlow();

  // The on-chain loan behind this route (null = none found -> fixture/demo mode).
  const [raw, setRaw] = useState<RawLoan | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetchRawLoanByDisplayId(lending, accounts.borrower.address, id)
      .then((r) => !cancelled && setRaw(r))
      .catch((e) => {
        console.warn('[pay] failed to read loan:', (e as Error).message);
        if (!cancelled) setRaw(null);
      });
    return () => {
      cancelled = true;
    };
  }, [lending, accounts, id]);

  // Real figures when we have the loan note, else the seeded fixtures so the screen still renders.
  const loan: Loan = raw ? toLoan(raw) : FEATURED_LOAN;
  const np: NextPayment = raw ? nextPayment(raw) : FIXTURE_NEXT;
  const [dollars, cents] = fmtUsd(np.amount).split('.');

  const sendPayment = async () => {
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

  // On a successful repay, move to the receipt (or, on the final payment, the completion screen).
  // Those screens read the resulting state from chain — see the getter TODOs in
  // lending_contract/src/main.nr.
  const onProvingClose = () => {
    const done = proving.phase === 'done';
    const final = np.isFinal;
    closeProving();
    if (done) nav(final ? `/loans/${id}/closed` : `/loans/${id}/pay/done`);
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
              {np.isFinal ? 'Final payment.' : 'Make a payment.'}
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
          <SectionOpener label={`Loan №${loan.id} · ${loan.label}`}>
            <StatusBadge status={loan.status === 'late' ? 'late' : 'on-track'} />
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
                <ProgressDiamonds total={loan.paymentsTotal} paid={loan.paymentsMade} />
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
                USDC · {np.isFinal ? 'final payment · closes the loan' : `due ${loan.nextDueDate || '—'}`}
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
            <div style={{ marginTop: 18, display: 'flex', gap: 8 }}>
              <PrimaryBtn onClick={sendPayment}>{np.isFinal ? 'Pay & close loan' : 'Send Payment'}</PrimaryBtn>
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
