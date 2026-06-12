import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { T, F } from '@/tokens';
import { Chrome, GhostBtn, PrimaryBtn, Solid } from '@/components';
import {
  CADENCE_OPTIONS,
  TERM_OPTIONS,
  useApplicationState,
  type Cadence,
} from '@/state/ApplicationState';
import { calcQuote, isTermCadenceValid, periodsFor, MAX_PAYMENTS } from '@/data/quote';
import { fetchCreditLimit } from '@/data/loans';
import { MAX_LIMIT } from '@/data/creditScore';
import { useAztec } from '@/aztec/AztecProvider';

const AMOUNT_MIN = 50;

const fmtCurrency = (n: number, digits = 2) =>
  n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });

export function L2LiveTerms() {
  const nav = useNavigate();
  const { loanDraft, updateLoanDraft } = useApplicationState();
  const { amount, termMonths, cadence } = loanDraft;
  const { accounts, lending } = useAztec();

  // The borrow ceiling is the borrower's CURRENT on-chain credit limit (CreditLineNote.limit), read
  // from the lending contract once on mount. The protocol MAX limit (the most any line can grow to at
  // top reputation) is the contract's MAX_LIMIT. Both are shown during the application below.
  const [creditLimit, setCreditLimit] = useState<number | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetchCreditLimit(lending, accounts.borrower.address)
      .then((lim) => {
        if (cancelled || lim <= AMOUNT_MIN) return;
        setCreditLimit(lim);
        // If the saved draft amount is above the real ceiling, pull it back down to the limit.
        if (amount > lim) updateLoanDraft({ amount: Math.round(lim / 50) * 50 });
      })
      .catch(() => {
        /* keep the fallback max */
      });
    return () => {
      cancelled = true;
    };
  }, [lending, accounts]);
  // Current limit = the borrower's line (slider ceiling); falls back to the protocol max until loaded.
  const currentLimit = creditLimit ?? MAX_LIMIT;
  const amountMax = currentLimit;

  const trackRef = useRef<HTMLDivElement>(null);
  const sliderPct = clamp01((amount - AMOUNT_MIN) / (amountMax - AMOUNT_MIN));

  const setAmountFromClientX = (clientX: number) => {
    const el = trackRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pct = clamp01((clientX - rect.left) / rect.width);
    const raw = AMOUNT_MIN + pct * (amountMax - AMOUNT_MIN);
    updateLoanDraft({ amount: Math.round(raw / 50) * 50 });
  };

  const onSliderDown = (e: React.PointerEvent) => {
    (e.target as Element).setPointerCapture?.(e.pointerId);
    setAmountFromClientX(e.clientX);
  };
  const onSliderMove = (e: React.PointerEvent) => {
    if (e.buttons !== 1) return;
    setAmountFromClientX(e.clientX);
  };

  const quote = useMemo(() => calcQuote(amount, termMonths, cadence), [amount, termMonths, cadence]);
  // The current term+cadence is only drawable if it stays within the contract's MAX_PAYMENTS cap.
  const currentValid = isTermCadenceValid(termMonths, cadence);

  /* Per-cadence preview math — drives the three cadence cards. A cadence whose payment count would
   * exceed the contract cap at the current term is shown as unavailable rather than quoted. */
  const cadencePreviews = useMemo(
    () =>
      CADENCE_OPTIONS.map((c) => {
        const valid = isTermCadenceValid(termMonths, c);
        const q = valid ? calcQuote(amount, termMonths, c) : null;
        return { label: c, valid, payments: periodsFor(termMonths, c), perPayment: q?.perPayment ?? 0 };
      }),
    [amount, termMonths]
  );

  return (
    <Chrome tab="UNRUGD — tune your loan" url="unrugd.xyz/borrow/tune" navActive="borrow">
      <div style={{ flex: 1, padding: '28px 48px', position: 'relative' }}>
        <h2
          style={{
            fontFamily: F.serif,
            fontWeight: 300,
            fontSize: 40,
            lineHeight: 0.95,
            letterSpacing: '-0.03em',
            margin: '0 0 20px',
            color: T.text,
          }}
        >
          Tune the loan, watch the rate.
        </h2>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          {/* Loan name — stored in the browser keyed by loan_id after draw-down (loanLabels); the
              note has no spare field for it, so nothing about the name touches the chain. */}
          <div
            style={{
              display: 'flex',
              alignItems: 'baseline',
              borderBottom: `1px solid ${T.rule}`,
              paddingBottom: 18,
            }}
          >
            <div style={leftColStyle}>
              <div style={fieldLabelStyle}>Loan name</div>
            </div>
            <input
              value={loanDraft.name}
              onChange={(e) => updateLoanDraft({ name: e.target.value })}
              placeholder="e.g. Studio runway, Q3"
              style={{
                flex: 1,
                marginLeft: 44,
                background: 'transparent',
                border: 0,
                borderBottom: `1px solid ${T.rule}`,
                padding: '6px 2px',
                fontFamily: F.serif,
                fontWeight: 300,
                fontSize: 28,
                letterSpacing: '-0.02em',
                color: T.text,
                outline: 'none',
              }}
            />
          </div>
          {/* Amount + slider */}
          <div
            style={{
              display: 'flex',
              alignItems: 'baseline',
              justifyContent: 'space-between',
              borderBottom: `1px solid ${T.rule}`,
              paddingBottom: 18,
            }}
          >
            <div style={leftColStyle}>
              <div style={fieldLabelStyle}>Amount</div>
              <div style={bigValueStyle}>${amount.toLocaleString()}</div>
              <div
                style={{
                  fontFamily: F.mono,
                  fontSize: 10,
                  color: T.stone,
                  marginTop: 6,
                  letterSpacing: '0.04em',
                }}
              >
                your limit ${currentLimit.toLocaleString()} · max ${MAX_LIMIT.toLocaleString()}
              </div>
            </div>
            <div style={{ flex: 1, marginLeft: 44 }}>
              <div
                ref={trackRef}
                onPointerDown={onSliderDown}
                onPointerMove={onSliderMove}
                style={{
                  position: 'relative',
                  height: 4,
                  background: T.rule,
                  marginTop: 26,
                  cursor: 'pointer',
                  touchAction: 'none',
                }}
              >
                <div
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    height: 4,
                    width: `${sliderPct * 100}%`,
                    background: T.text,
                    pointerEvents: 'none',
                  }}
                />
                <div
                  style={{
                    position: 'absolute',
                    top: -7,
                    left: `calc(${sliderPct * 100}% - 9px)`,
                    pointerEvents: 'none',
                  }}
                >
                  <Solid size={16} color={T.accent} />
                </div>
                <div
                  style={{
                    position: 'absolute',
                    top: 14,
                    left: 0,
                    fontFamily: F.mono,
                    fontSize: 10,
                    color: T.stone,
                  }}
                >
                  ${AMOUNT_MIN}
                </div>
                <div
                  style={{
                    position: 'absolute',
                    top: 14,
                    right: 0,
                    fontFamily: F.mono,
                    fontSize: 10,
                    color: T.stone,
                  }}
                >
                  ${amountMax.toLocaleString()} max
                </div>
              </div>
            </div>
          </div>

          {/* Term chips */}
          <div
            style={{
              display: 'flex',
              alignItems: 'baseline',
              justifyContent: 'space-between',
              borderBottom: `1px solid ${T.rule}`,
              paddingBottom: 18,
            }}
          >
            <div style={leftColStyle}>
              <div style={fieldLabelStyle}>Term</div>
              <div style={bigValueStyle}>{termMonths} mo</div>
            </div>
            <div style={{ flex: 1, marginLeft: 44, display: 'flex', gap: 8, marginTop: 26 }}>
              {TERM_OPTIONS.map((m) => {
                const valid = isTermCadenceValid(m, cadence);
                return (
                  <button
                    key={m}
                    type="button"
                    disabled={!valid}
                    onClick={() => valid && updateLoanDraft({ termMonths: m })}
                    title={valid ? undefined : `Over ${MAX_PAYMENTS} payments at ${cadence.toLowerCase()} cadence`}
                    style={chipBtnStyle(m === termMonths, !valid)}
                  >
                    {m} mo
                  </button>
                );
              })}
            </div>
          </div>

          {/* Repayment cadence */}
          <div
            style={{
              display: 'flex',
              alignItems: 'baseline',
              justifyContent: 'space-between',
              borderBottom: `1px solid ${T.rule}`,
              paddingBottom: 18,
            }}
          >
            <div style={leftColStyle}>
              <div style={fieldLabelStyle}>Repayment</div>
              <div style={bigValueStyle}>{cadence}</div>
              <div
                style={{
                  fontFamily: F.mono,
                  fontSize: 10,
                  color: T.stone,
                  marginTop: 6,
                  letterSpacing: '0.04em',
                }}
              >
                {cadence === 'Monthly'
                  ? 'auto-debit on the 16th'
                  : cadence === 'Weekly'
                    ? 'auto-debit weekly'
                    : 'auto-debit daily'}
              </div>
            </div>
            <div style={{ flex: 1, marginLeft: 44, display: 'flex', gap: 8, marginTop: 26 }}>
              {cadencePreviews.map((p) => {
                const active = p.label === cadence;
                return (
                  <button
                    key={p.label}
                    type="button"
                    disabled={!p.valid}
                    onClick={() => p.valid && updateLoanDraft({ cadence: p.label as Cadence })}
                    title={p.valid ? undefined : `${p.payments} payments exceeds the ${MAX_PAYMENTS}-payment limit at this term`}
                    style={{
                      flex: 1,
                      padding: '12px 14px',
                      border: `1px solid ${active ? T.text : T.rule}`,
                      background: active ? T.statusBg : 'transparent',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                      cursor: p.valid ? 'pointer' : 'not-allowed',
                      opacity: p.valid ? 1 : 0.4,
                      textAlign: 'left',
                      font: 'inherit',
                    }}
                  >
                    <span style={{ fontFamily: F.sans, fontSize: 13, fontWeight: 500, color: T.text }}>
                      {p.label}
                    </span>
                    <span style={{ fontFamily: F.mono, fontSize: 10, color: T.stone, letterSpacing: '0.04em' }}>
                      {p.valid ? `${p.payments} payments · $${fmtCurrency(p.perPayment)}` : 'too many payments'}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Live result strip */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 0 }}>
            <div style={{ padding: '0 24px 0 0' }}>
              <div style={fieldLabelStyle}>Rate</div>
              <div
                style={{
                  fontFamily: F.serif,
                  fontSize: 52,
                  fontWeight: 300,
                  letterSpacing: '-0.04em',
                  lineHeight: 1,
                  color: T.accent,
                }}
              >
                {quote.rate.toFixed(1)}
                <span style={{ fontSize: 26 }}>%</span>
              </div>
              <div style={{ fontFamily: F.mono, fontSize: 10, color: T.stone, marginTop: 6 }}>
                APR · fixed
              </div>
            </div>
            <div style={{ padding: '0 24px', borderLeft: `1px solid ${T.rule}` }}>
              <div style={fieldLabelStyle}>Per payment</div>
              <div
                style={{
                  fontFamily: F.serif,
                  fontSize: 42,
                  fontWeight: 300,
                  letterSpacing: '-0.04em',
                  lineHeight: 1,
                  color: T.text,
                }}
              >
                ${fmtCurrency(quote.perPayment)}
              </div>
            </div>
            <div style={{ padding: '0 0 0 24px', borderLeft: `1px solid ${T.rule}` }}>
              <div style={fieldLabelStyle}>Total interest</div>
              <div
                style={{
                  fontFamily: F.serif,
                  fontSize: 42,
                  fontWeight: 300,
                  letterSpacing: '-0.04em',
                  lineHeight: 1,
                  color: T.text,
                }}
              >
                ${fmtCurrency(quote.totalInterest)}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
            <PrimaryBtn onClick={() => currentValid && nav('/borrow/confirm')} disabled={!currentValid}>
              Sign &amp; receive funds
            </PrimaryBtn>
            {!currentValid && (
              <span style={{ fontFamily: F.mono, fontSize: 10, color: T.stone, letterSpacing: '0.04em' }}>
                {periodsFor(termMonths, cadence)} payments exceeds the {MAX_PAYMENTS}-payment limit — shorten the term or slow the cadence
              </span>
            )}
          </div>
        </div>
      </div>
    </Chrome>
  );
}

const leftColStyle = {
  width: 280,
  flexShrink: 0,
} as const;

const fieldLabelStyle = {
  fontFamily: F.mono,
  fontSize: 10,
  color: T.stone,
  letterSpacing: '0.10em',
  textTransform: 'uppercase',
} as const;

const bigValueStyle = {
  fontFamily: F.serif,
  fontSize: 60,
  fontWeight: 300 as const,
  letterSpacing: '-0.04em',
  lineHeight: 1,
  color: T.text,
};

function chipBtnStyle(active: boolean, disabled = false) {
  return {
    padding: '7px 13px',
    fontFamily: F.sans,
    fontSize: 12,
    fontWeight: 500,
    border: `1px solid ${active ? T.text : T.rule}`,
    background: active ? T.statusBg : 'transparent',
    color: active ? T.statusFg : T.stone,
    cursor: disabled ? 'not-allowed' : 'pointer',
    opacity: disabled ? 0.4 : 1,
  } as const;
}

function clamp01(x: number) {
  return Math.max(0, Math.min(1, x));
}
