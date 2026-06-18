import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { T, F } from '@/tokens';
import {
  Chrome,
  EditableField,
  GhostBtn,
  KV,
  PrimaryBtn,
  SectionOpener,
  SelectField,
} from '@/components';
import {
  CADENCE_OPTIONS,
  useApplicationState,
  type Cadence,
} from '@/state/ApplicationState';
import { calcQuote } from '@/data/quote';
import { fetchCreditLine, type CreditLine } from '@/data/loans';
import { useAztec } from '@/aztec/AztecProvider';

/* L1 exposes a deliberately narrow set of terms — for the "classic form"
 * three-option presentation. The richer set lives on /borrow/tune. */
const L1_TERM_OPTIONS = [1, 6, 12] as const;
type L1Term = (typeof L1_TERM_OPTIONS)[number];

const TERM_OPTION_ITEMS = L1_TERM_OPTIONS.map((m) => ({
  value: m,
  label: `${m} ${m === 1 ? 'month' : 'months'}`,
}));

const CADENCE_OPTION_ITEMS = CADENCE_OPTIONS.map((c) => ({ value: c, label: c }));

const fmtCurrency = (n: number) =>
  n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function snapTerm(m: number): L1Term {
  let best: L1Term = L1_TERM_OPTIONS[0];
  let bestDist = Math.abs(m - best);
  for (const opt of L1_TERM_OPTIONS) {
    const d = Math.abs(m - opt);
    if (d < bestDist) {
      best = opt;
      bestDist = d;
    }
  }
  return best;
}

export function L1ClassicForm() {
  const nav = useNavigate();
  const { accounts, lending } = useAztec();
  const { loanDraft, updateLoanDraft } = useApplicationState();
  const { amount, termMonths, cadence, name } = loanDraft;

  // The borrower's real on-chain credit line (null while loading / on error /
  // if they haven't opened one yet -> show nothing rather than invent a number).
  const [creditLine, setCreditLine] = useState<CreditLine | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetchCreditLine(lending, accounts.borrower.address)
      .then((cl) => !cancelled && setCreditLine(cl))
      .catch((e) => {
        console.warn('[borrow] failed to read credit line:', (e as Error).message);
        if (!cancelled) setCreditLine(null);
      });
    return () => {
      cancelled = true;
    };
  }, [lending, accounts]);

  /* If the user arrived from /borrow/tune holding a term value that's not in
   * L1's narrow set (e.g. 3 or 36), snap it to the nearest L1 option so the
   * dropdown's display matches state. */
  useEffect(() => {
    if (!L1_TERM_OPTIONS.includes(termMonths as L1Term)) {
      updateLoanDraft({ termMonths: snapTerm(termMonths) });
    }
  }, [termMonths, updateLoanDraft]);

  const displayTerm: L1Term = L1_TERM_OPTIONS.includes(termMonths as L1Term)
    ? (termMonths as L1Term)
    : snapTerm(termMonths);

  const quote = useMemo(
    () => calcQuote(amount, displayTerm, cadence),
    [amount, displayTerm, cadence]
  );

  return (
    <Chrome tab="UNRUGD — borrow" url="unrugd.xyz/borrow" navActive="borrow">
      <div
        style={{
          flex: 1,
          padding: '36px 48px',
          display: 'grid',
          gridTemplateColumns: '1.4fr 1fr',
          gap: 56,
          position: 'relative',
        }}
      >
        <div>
          <h2
            style={{
              fontFamily: F.serif,
              fontWeight: 300,
              fontSize: 44,
              lineHeight: 0.95,
              letterSpacing: '-0.03em',
              margin: '0 0 28px',
              color: T.text,
            }}
          >
            How much, and for how long?
          </h2>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
            <EditableField
              label="Amount"
              value={String(amount)}
              onChange={(v) => updateLoanDraft({ amount: v === '' ? 0 : Number(v) })}
              numeric
              prefix="$"
              suffix="USDC"
              placeholder="0"
            />

            {creditLine && (
              <span
                style={{
                  fontFamily: F.mono,
                  fontSize: 11,
                  color: T.stone,
                  letterSpacing: '0.06em',
                  marginTop: -10,
                }}
              >
                Available to borrow: ${Number(creditLine.available).toLocaleString()}
              </span>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
              <SelectField
                label="Term"
                value={displayTerm}
                onChange={(m) => updateLoanDraft({ termMonths: m })}
                options={TERM_OPTION_ITEMS}
              />
              <SelectField
                label="Repayment"
                value={cadence}
                onChange={(c) => updateLoanDraft({ cadence: c as Cadence })}
                options={CADENCE_OPTION_ITEMS}
              />
            </div>

            <EditableField
              label="Name this loan (optional)"
              value={name}
              onChange={(v) => updateLoanDraft({ name: v })}
              sub="Shows up in your dashboard. Never seen by lenders."
            />
          </div>
        </div>

        <div
          style={{
            border: `1px solid ${T.text}`,
            background: T.cardBg,
            padding: 26,
            display: 'flex',
            flexDirection: 'column',
            gap: 16,
          }}
        >
          <SectionOpener label="Your quote" />
          <div>
            <div
              style={{
                fontFamily: F.serif,
                fontSize: 64,
                fontWeight: 300,
                lineHeight: 1,
                letterSpacing: '-0.04em',
                color: T.text,
              }}
            >
              {quote.rate.toFixed(1)}
              <span style={{ fontSize: 34 }}>%</span>
            </div>
            <div style={{ fontFamily: F.mono, fontSize: 11, color: T.stone, marginTop: 6, letterSpacing: '0.06em' }}>
              APR · fixed
            </div>
          </div>
          <div style={{ height: 1, background: T.rule }} />
          <KV label={cadence.toLowerCase()} value={`$${fmtCurrency(quote.perPayment)}`} />
          <KV label="Total interest" value={`$${fmtCurrency(quote.totalInterest)}`} />
          <KV label="Payments" value={`${quote.totalPeriods}`} />
          <PrimaryBtn
            style={{ justifyContent: 'center', marginTop: 6 }}
            onClick={() => nav('/borrow/confirm')}
          >
            Continue to sign
          </PrimaryBtn>
          <GhostBtn style={{ justifyContent: 'center', display: 'flex' }} onClick={() => nav('/borrow/tune')}>
            Customize terms
          </GhostBtn>
          <span
            style={{
              fontFamily: F.mono,
              fontSize: 10,
              color: T.stone,
              lineHeight: 1.5,
              letterSpacing: '0.02em',
            }}
          >
            Disbursed to 0x71f4…a2c1 in &lt;30 seconds. Default reports to your UNRUGD history.
          </span>
        </div>
      </div>
    </Chrome>
  );
}
