import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Fr } from '@aztec/aztec.js/fields';
import { T, F, type LoanStatus } from '@/tokens';
import { fpcProfile, fpcSend } from '@/aztec/fpc/feePayment';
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
import type { PaymentReceiptState } from '@/data/types';
import { fmtAddr } from '@/data/loans';
import { usdToBaseUnits, baseUnitsToUsd } from '@/data/money';
import { useBorrowerLoans } from '@/data/useBorrowerLoans';
import { FEATURED_LOAN, NEXT_PAYMENT, WALLET } from '@/data/fixtures';
import { useAztec } from '@/aztec/AztecProvider';
import { useProvingFlow } from '@/aztec/useProvingFlow';

const PROFILE_OPTS = { profileMode: 'full', skipProofGeneration: true } as const;

export function PayScreen() {
  const nav = useNavigate();
  const { loanId } = useParams<{ loanId: string }>();
  const id = loanId ?? FEATURED_LOAN.id;
  const { accounts, lending, token, vault, wallet } = useAztec();
  const { state: proving, run: runProving, close: closeProving } = useProvingFlow();

  // The loan comes from the shared borrower-loans cache (warm when arriving from the dashboard, so
  // no fixture flash; on a cold deep-link it loads once). The private USDC balance (disbursed loans
  // land in the private account) is a small read kept local.
  const { data: loans } = useBorrowerLoans();
  const loan = loans?.find((l) => l.id === id) ?? null;
  const [borrowerBal, setBorrowerBal] = useState<number | null>(null);
  useEffect(() => {
    let cancelled = false;
    const owner = accounts.borrower.address;
    token.methods
      .balance_of_private(owner)
      .simulate({ from: owner })
      // Private USDC balance is 4dp base units -> dollars for display.
      .then((s) => !cancelled && setBorrowerBal(baseUnitsToUsd(Number((s as { result?: unknown }).result ?? s))))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [token, accounts, id]);

  const L = loan ?? FEATURED_LOAN;
  const nextPrincipal = L.nextPaymentPrincipal ?? NEXT_PAYMENT.principal;
  const nextInterest = L.nextPaymentInterest ?? NEXT_PAYMENT.interest;
  const payAmount = nextPrincipal + nextInterest;
  const [payWhole, payCents] = payAmount.toFixed(2).split('.');
  const afterRemaining = Math.max(0, L.remaining - nextPrincipal);
  const afterPaymentsLeft = Math.max(0, L.paymentsTotal - L.paymentsMade - 1);
  const afterNextDue = (L.afterNextDueDate ?? NEXT_PAYMENT.afterNextDue) || '—';
  const afterFinal = L.finalPaymentDate || NEXT_PAYMENT.afterFinal;
  const borrowerAddr = fmtAddr(accounts.borrower.address.toString());
  const available = borrowerBal ?? WALLET.balance;
  const month = (L.nextDueDate || '').split(' ')[0];

  // Send Payment -> the lending contract's repay(loan_id, nonce). repay pops the loan note, computes
  // this period's amortised split, and has the vault pull the payment from the borrower's PRIVATE
  // token balance (transfer_private_to_public, #[authorize_once]). The authwit for that pull is
  // created EXPLICITLY here and baked into the interaction: send() would auto-capture it during the
  // wallet's pre-simulation, but profile() doesn't run that step, so without it profiling fails and
  // the modal loses its circuit breakdown. The pull action must match the contract's exactly —
  // amount = this period's due from the TS schedule mirror (proven parity with the Noir math), and
  // the same nonce goes to both the authwit action and repay. Receipt shown once the tx confirms.
  const sendPayment = async () => {
    // No on-chain loan behind this view (fixture demo): the button is disabled, but guard anyway —
    // faking a receipt without a tx would let "payments" happen that never move any contract state.
    if (!loan?.loanIdHex) return;
    const borrower = accounts.borrower.address;
    // The authwit must authorize the EXACT base-unit amount the contract's repay() pulls. payAmount
    // is display dollars (toLoan ÷10^4); ×10^4 round-trips back to the contract's period-due base
    // units exactly (the TS schedule mirror has proven parity with the Noir math).
    const amountDue = usdToBaseUnits(payAmount);
    const nonce = Fr.random();
    const pull = await token.methods
      .transfer_private_to_public(borrower, vault.address, amountDue, nonce)
      .getFunctionCall();
    const authWit = await wallet.createAuthWit(borrower, { caller: vault.address, call: pull });
    const repayCall = lending.methods
      .repay(Fr.fromHexString(loan.loanIdHex), nonce)
      .with({ authWitnesses: [authWit] });
    try {
      await runProving(`Paying $${payAmount.toFixed(2)}`, [
        {
          label: `Repay loan ${L.id}`,
          visibility: 'private', // consumes + re-issues the private LoanNote; vault pull via authwit
          profile: () => fpcProfile(repayCall, borrower, PROFILE_OPTS),
          send: () => fpcSend(repayCall, borrower),
        },
      ]);
    } catch {
      // surfaced in the modal; stay on the page
    }
  };

  // Move to the receipt only after the user dismisses a successful proof. The receipt screen's own
  // loan read is POST-payment (the tx has mined), so hand it the exact figures of the payment just
  // made — its split, the due date it covered, and the real tx hash from the proving flow.
  const onProvingClose = () => {
    const done = proving.phase === 'done';
    const txHash = proving.txHashes[0];
    closeProving();
    if (done) {
      const state: PaymentReceiptState = {
        amount: payAmount,
        principal: nextPrincipal,
        interest: nextInterest,
        dueDate: L.nextDueDate,
        loanPrincipal: L.principal,
        postedAtMs: Date.now(),
        txHash,
      };
      nav(`/loans/${id}/pay/done`, { state });
    }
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
              Loans / №{L.id} / Pay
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
              {month ? `${month} payment.` : 'Make a payment.'}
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
              {borrowerAddr}
            </span>
            <br />
            <span style={{ color: T.text }}>${available.toLocaleString()} USDC available</span>
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <SectionOpener label={`Loan №${L.id} · ${L.label}`}>
            <StatusBadge status={L.status as LoanStatus} />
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
                ${L.remaining.toLocaleString()}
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
                <ProgressDiamonds total={L.paymentsTotal} paid={L.paymentsMade} />
              </div>
            </div>
            <Stat label="paid" value={`$${L.paidAmount.toLocaleString()}`} sub={`${L.paymentsMade} of ${L.paymentsTotal}`} />
            <Stat label="monthly" value={`$${L.monthlyPayment.toLocaleString()}`} />
            <Stat label="rate" value={`${L.rate}%`} sub="fixed" />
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
                ${payWhole}<span style={{ fontSize: 54, letterSpacing: '-0.03em' }}>.{payCents}</span>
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
                USDC · due {L.nextDueDate || '—'}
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
              <span style={{ fontFamily: F.mono, fontSize: 13, color: T.text }}>${nextPrincipal.toFixed(2)}</span>
              <span style={{ color: T.stone }}>Interest</span>
              <span style={{ fontFamily: F.mono, fontSize: 13, color: T.text }}>${nextInterest.toFixed(2)}</span>
              <span style={{ color: T.stone }}>
                Network fee
              </span>
              <span style={{ fontFamily: F.mono, fontSize: 13, color: T.text }}>$0.00</span>
              <span style={{ color: T.stone }}>From</span>
              <span style={{ fontFamily: F.mono, fontSize: 12, color: T.text }}>{borrowerAddr}</span>
            </div>
            <div style={{ marginTop: 18, display: 'flex', gap: 8 }}>
              <PrimaryBtn onClick={sendPayment} disabled={!loan?.loanIdHex}>
                Send Payment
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
              <KV label="Remaining" value={`$${afterRemaining.toLocaleString()}`} big />
              <KV
                label="Payments left"
                value={`${afterPaymentsLeft} of ${L.paymentsTotal}`}
              />
              <KV label="Next due" value={afterNextDue} />
              <KV label="Final payment" value={afterFinal} />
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
