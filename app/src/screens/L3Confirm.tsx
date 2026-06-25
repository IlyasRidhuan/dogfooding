import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { T, F } from '@/tokens';
import { Chrome, Diamond, GhostBtn, PrimaryBtn, ProvingModal, SectionOpener, Solid } from '@/components';
import { useApplicationState, type Cadence } from '@/state/ApplicationState';
import { calcQuote, Quote } from '@/data/quote';
import { activeLoanIdSet, fetchActiveLoans } from '@/data/loans';
import { setLoanLabel } from '@/data/loanClientStore';
import { useAztec } from '@/aztec/AztecProvider';
import { useProvingFlow } from '@/aztec/useProvingFlow';

const PROFILE_OPTS = { profileMode: 'full', skipProofGeneration: true } as const;

/* Anchor the schedule to a fixed "today" so the mock is deterministic. */
const START = new Date(2026, 5, 16); // Jun 16, 2026

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function addPeriods(date: Date, periods: number, cadence: Cadence): Date {
  const d = new Date(date);
  switch (cadence) {
    case 'Daily':   d.setDate(d.getDate() + periods); break;
    case 'Weekly':  d.setDate(d.getDate() + periods * 7); break;
    case 'Monthly': d.setMonth(d.getMonth() + periods); break;
  }
  return d;
}

function fmtDate(d: Date, withYear = false): string {
  return `${MONTHS[d.getMonth()]} ${d.getDate()}${withYear ? `, ${d.getFullYear()}` : ''}`;
}

const fmtCurrency = (n: number) =>
  n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function L3Confirm() {
  const nav = useNavigate();
  const { loanDraft } = useApplicationState();
  const { amount, termMonths, cadence } = loanDraft;
  const { accounts, lending } = useAztec();
  const { state: proving, run: runProving, close: closeProving } = useProvingFlow();
  // A defaulted loan blocks new borrowing (the contract silently skips the draw). Disable "Get Funds"
  // up front when any of the borrower's loans reads as defaulted — same public-status signal PayScreen
  // uses to grey out "Send Payment". (A past-grace loan not yet marked DEFAULT won't show here.)
  const [hasDefault, setHasDefault] = useState(false);
  // Notice shown on the proving overlay's completion line when a draw releases no funds (the borrower
  // has a defaulted loan that wasn't yet marked, so the button wasn't greyed). Known up front from a
  // simulate, so it appears exactly when proving finishes — no post-tx poll.
  const [drawNotice, setDrawNotice] = useState<{ tone: 'info' | 'alert'; text: string } | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetchActiveLoans(lending, accounts.borrower.address)
      .then((ls) => !cancelled && setHasDefault(ls.some((l) => l.status === 'default')))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [lending, accounts]);

  const quote = useMemo(() => calcQuote(amount, termMonths, cadence), [amount, termMonths, cadence]);

  const lastDate = useMemo(
    () => fmtDate(addPeriods(START, quote.totalPeriods - 1, cadence), true),
    [quote.totalPeriods, cadence]
  );
  const firstDate = fmtDate(START, true);

  const drawDownLoan = async (quote: Quote) => {
    if (hasDefault) return; // a defaulted loan blocks new borrowing
    const borrower = accounts.borrower;

    // The contract takes integers (u32/u128/u64), so every field must be a
    // whole number/bigint and satisfy the contract's divisibility asserts.
    const SECS_PER_CADENCE = { Daily: 86_400n, Weekly: 604_800n, Monthly: 2_592_000n } as const;
    const periods = BigInt(quote.totalPeriods);
    const freqSecs = SECS_PER_CADENCE[cadence];
    // duration = freq * periods  => duration % freq == 0 holds exactly.
    const durationSecs = freqSecs * periods;
    // Drawn at the exact requested amount: the contract no longer requires principal to divide
    // evenly across payments — its final installment absorbs the remainder (principal % payments).
    const principal = BigInt(Math.round(quote.principal));

    const call = lending.methods.draw_down(borrower.address.toField(), {
      principal,
      apr_in_bps: Math.round(quote.rate * 100), // 7.2% -> 720 bps
      loan_duration_in_secs: durationSecs,
      payment_freq_in_secs: freqSecs,
    });
    // Will this draw actually release funds? draw_down returns false if it's blocked by a defaulted
    // loan (it still marks the default + flips the credit line, but creates no loan). The return value
    // only comes from simulate (not the tx receipt), and it's fast — so we know the outcome before the
    // proof finishes and can show it on the overlay at the `done` stage with no extra wait.
    const sim = await call.simulate({ from: borrower.address }).catch(() => null);
    const drawn = sim == null || sim.result !== false; // false only when draw_down returned false (blocked)
    setDrawNotice(drawn ? null : { tone: 'alert', text: 'No funds drawn — you have a defaulted loan.' });

    // Snapshot existing loan ids so we can identify the one this draw-down creates and remember its
    // label (labels aren't stored on-chain — see loanClientStore).
    const before = await activeLoanIdSet(lending, borrower.address).catch(() => new Set<string>());
    try {
      await runProving(`Drawing $${amount.toLocaleString()}`, [
        {
          label: 'Draw down loan',
          visibility: 'private', // draw_down mutates private loan + credit-line notes
          profile: () => call.profile({ ...PROFILE_OPTS, from: borrower.address }),
          send: () => call.send({ from: borrower.address }), // still sent when blocked: marks the default
        },
      ]);
      // On a successful draw, find the freshly-created loan_id and store its label. The new note can
      // lag the PXE's note discovery briefly, so retry a few times. (Skip when no loan was created.)
      if (drawn) {
        const labelText = loanDraft.name.trim() || `$${amount.toLocaleString()} loan`;
        for (let i = 0; i < 4; i++) {
          const after = await activeLoanIdSet(lending, borrower.address).catch(() => new Set<string>());
          const created = [...after].find((id) => !before.has(id));
          if (created) {
            setLoanLabel(created, labelText);
            break;
          }
          await new Promise((r) => setTimeout(r, 1200));
        }
      }
    } catch {
      // surfaced in the modal; stay on the page
    }
  };

  // After a successful draw-down, head to the loans dashboard on dismiss.
  const onProvingClose = () => {
    const done = proving.phase === 'done';
    closeProving();
    if (done) nav('/loans');
  };

  return (
    <Chrome tab="UNRUGD — confirm & sign" url="unrugd.xyz/borrow/confirm" navActive="borrow">
      <ProvingModal {...proving} notice={drawNotice ?? undefined} onClose={onProvingClose} />
      <div style={{ flex: 1, padding: '34px 48px', position: 'relative' }}>
        <div
          style={{
            fontFamily: F.mono,
            fontSize: 10,
            color: T.stone,
            letterSpacing: '0.14em',
            textTransform: 'uppercase',
          }}
        >
          Final step
        </div>
        <h2
          style={{
            fontFamily: F.serif,
            fontWeight: 300,
            fontSize: 44,
            lineHeight: 0.95,
            letterSpacing: '-0.03em',
            margin: '10px 0 26px',
            color: T.text,
          }}
        >
          Sign and we send the funds.
        </h2>

        <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 1fr', gap: 44, alignItems: 'start' }}>
          <div style={{ border: `1px solid ${T.text}`, background: T.cardBg, padding: 28 }}>
            <SectionOpener label="Loan agreement" />
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '150px 1fr',
                rowGap: 14,
                columnGap: 24,
                fontSize: 14,
                fontFamily: F.text,
                marginTop: 16,
              }}
            >
              <span style={{ color: T.stone }}>Loan</span>
              <span style={{ color: T.text }}>${amount.toLocaleString()} USDC</span>
              <span style={{ color: T.stone }}>Term</span>
              <span style={{ color: T.text }}>
                {termMonths} {termMonths === 1 ? 'month' : 'months'} · {cadence.toLowerCase()}
              </span>
              <span style={{ color: T.stone }}>Rate</span>
              <span style={{ color: T.text }}>{quote.rate.toFixed(1)}% APR fixed</span>
              <span style={{ color: T.stone }}>First payment</span>
              <span style={{ color: T.text }}>{firstDate}</span>
              <span style={{ color: T.stone }}>Last payment</span>
              <span style={{ color: T.text }}>{lastDate}</span>
              <span style={{ color: T.stone }}>Total payments</span>
              <span style={{ color: T.text }}>
                {quote.totalPeriods} × ${fmtCurrency(quote.perPayment)}
              </span>
              <span style={{ color: T.stone }}>Disbursement</span>
              <span style={{ fontFamily: F.mono, fontSize: 12, color: T.text }}>0x71f4…a2c1</span>
            </div>
            <div style={{ height: 1, background: T.rule, margin: '22px 0' }} />
            {/* <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
              <Solid size={12} color={T.text} hollow style={{ marginTop: 3 }} />
              <span style={{ fontFamily: F.text, fontSize: 12, color: T.stone, lineHeight: 1.5 }}>
                I have read and agree to the loan agreement. I understand that failure to repay damages my reputation
                and will be visible to future lenders on UNRUGD.
              </span>
            </div> */}
            {hasDefault && (
              <div style={{ marginTop: 18, fontFamily: F.text, fontSize: 12, color: T.alert, lineHeight: 1.5 }}>
                You have a defaulted loan, which blocks new borrowing. Resolve it before drawing again.
              </div>
            )}
            <div style={{ marginTop: 24, display: 'flex', gap: 10 }}>
              <PrimaryBtn
                onClick={() => drawDownLoan(quote)}
                disabled={hasDefault}
                style={hasDefault ? { opacity: 0.45, cursor: 'not-allowed' } : undefined}
              >
                Get Funds
              </PrimaryBtn>
              <GhostBtn onClick={() => nav('/borrow')}>Back</GhostBtn>
            </div>
          </div>

          <div>
            <SectionOpener label="Repayment schedule" />

            <div style={{ marginTop: 16 }}>
              <div
                style={{
                  fontFamily: F.mono,
                  fontSize: 10,
                  color: T.stone,
                  letterSpacing: '0.10em',
                  textTransform: 'uppercase',
                }}
              >
                per payment
              </div>
              <div
                style={{
                  fontFamily: F.serif,
                  fontWeight: 300,
                  fontSize: 56,
                  letterSpacing: '-0.04em',
                  lineHeight: 0.95,
                  color: T.text,
                  marginTop: 2,
                }}
              >
                ${fmtCurrency(quote.perPayment)}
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
                USDC · {quote.totalPeriods} {cadence.toLowerCase()} payment
                {quote.totalPeriods === 1 ? '' : 's'}
              </div>
            </div>

            {/* Timeline rail: diamond endpoints, hairline between, first/last dates. */}
            <div style={{ marginTop: 24, marginBottom: 22 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <Diamond size={11} color={T.text} />
                <div style={{ flex: 1, height: 1, background: T.rule }} />
                <Diamond size={11} color={T.text} />
              </div>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  marginTop: 10,
                  fontFamily: F.text,
                  fontSize: 13,
                  color: T.text,
                }}
              >
                <span>{firstDate}</span>
                <span>{lastDate}</span>
              </div>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  marginTop: 2,
                  fontFamily: F.mono,
                  fontSize: 10,
                  color: T.stone,
                  letterSpacing: '0.06em',
                  textTransform: 'uppercase',
                }}
              >
                <span>first</span>
                <span>last</span>
              </div>
            </div>

            <div
              style={{
                borderTop: `1px solid ${T.rule}`,
                borderBottom: `1px solid ${T.rule}`,
                padding: '12px 0',
                display: 'flex',
                flexDirection: 'column',
                gap: 7,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                <span style={{ fontFamily: F.text, fontSize: 13, color: T.stone }}>Total Principal</span>
                <span
                  style={{
                    fontFamily: F.sans,
                    fontSize: 13,
                    fontWeight: 500,
                    color: T.text,
                  }}
                >
                  ${fmtCurrency(quote.totalPaid)}
                </span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                <span style={{ fontFamily: F.text, fontSize: 13, color: T.stone }}>Total interest</span>
                <span
                  style={{
                    fontFamily: F.sans,
                    fontSize: 13,
                    fontWeight: 500,
                    color: T.text,
                  }}
                >
                  ${fmtCurrency(quote.totalInterest)}
                </span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                <span style={{ fontFamily: F.text, fontSize: 13, color: T.stone }}>Total to repay</span>
                <span
              style={{
                    fontFamily: F.sans,
                    fontSize: 13,
                    fontWeight: 500,
                    color: T.text,
                  }}
                >
                  ${fmtCurrency(quote.totalPaid)}
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </Chrome>
  );
}
