import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Fr } from '@aztec/aztec.js/fields';
import { T, F } from '@/tokens';
import { fpcProfile, fpcSend } from '@/aztec/fpc/feePayment';
import { Chrome, GhostBtn, ProvingModal, SectionOpener } from '@/components';
import {
  DEFAULT_GRACE_SECS,
  TIME_CHECKS_DISABLED,
  fetchLoanBook,
  loanBookSupported,
  type PublicLoan,
  type PublicLoanStatus,
} from '@/data/loanBook';
import { useAztec } from '@/aztec/AztecProvider';
import { useProvingFlow } from '@/aztec/useProvingFlow';

const PROFILE_OPTS = { profileMode: 'full', skipProofGeneration: true } as const;

/* Lender's loan book: every loan's id + next payment time, from the contract's PUBLIC mirror.
 * Deliberately terms-free — principal/rate/schedule live in the borrower's private notes; what the
 * lender (or anyone) can see is the loan id, when the next payment is due, and the standing.
 */

const STATUS_COLOR: Record<PublicLoanStatus, string> = {
  'on-track': T.accent,
  closed: T.stone,
  late: '#b3403a',
  cured: T.accent2 ?? T.accent,
  default: '#b3403a',
  unknown: T.stone,
};

const fmtDueTime = (ts: number): string =>
  ts <= 0
    ? '—'
    : new Date(ts * 1000).toLocaleString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });

export function LenderLoanBookScreen() {
  const nav = useNavigate();
  const { lending, accounts, wallet } = useAztec();
  const { state: proving, run: runProving, close: closeProving } = useProvingFlow();
  const [loans, setLoans] = useState<PublicLoan[] | null>(null);
  const [readFailed, setReadFailed] = useState(false);
  // false = the DEPLOYED contract predates the loan-book bytecode (no events ever emitted, no
  // get_loan_status view) — its book is empty forever until a fresh deploy.
  const [supported, setSupported] = useState<boolean | null>(null);

  const refresh = useCallback(async () => {
    try {
      const book = await fetchLoanBook(lending, accounts.lender.address);
      setLoans(book);
      // Disambiguate an empty book: stale bytecode vs genuinely no loans drawn yet.
      if (book.length === 0) {
        setSupported(await loanBookSupported(lending, accounts.lender.address));
      } else {
        setSupported(true);
      }
    } catch (e) {
      console.warn('loan book read failed', e);
      setReadFailed(true);
    }
  }, [lending, accounts]);

  useEffect(() => {
    void refresh();
    // Repayments move next_heartbeat_ts from the borrower side — poll like the other pool screens.
    const t = setInterval(() => void refresh(), 8_000);
    return () => clearInterval(t);
  }, [refresh]);

  const nowSec = Date.now() / 1000;

  // Permissionless standing transitions: anyone may flag an overdue loan as late, and a late (or
  // still-unmarked) loan as defaulted once it is overdue past the 30-day grace. Both are PUBLIC
  // calls; the contract enforces the timing (reverts surface in the modal), and the
  // LoanStatusChanged event + the post-tx refresh update the book.
  const markLoan = async (l: PublicLoan, action: 'late' | 'default') => {
    const lender = accounts.lender.address;
    const call =
      action === 'late'
        ? lending.methods.mark_loan_late(Fr.fromHexString(l.loanIdHex))
        : lending.methods.mark_default(Fr.fromHexString(l.loanIdHex));
    // AVM L2/DA gas for this public mark lives on the raw simulation's gasUsed.publicGas (same
    // pattern as Deposit/Withdraw).
    const publicGasOf = async (interaction: { request: () => Promise<unknown> }) => {
      const payload = await interaction.request();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const sim: any = await wallet.simulateTx(payload as any, { from: lender });
      const pub = sim?.gasUsed?.publicGas;
      return { gasUsed: { publicGas: { l2Gas: pub?.l2Gas, daGas: pub?.daGas } } };
    };
    try {
      await runProving(`Marking ${l.displayId} ${action}`, [
        {
          label: action === 'late' ? `Mark ${l.displayId} late` : `Mark ${l.displayId} defaulted`,
          visibility: 'public',
          profile: () => fpcProfile(call, lender, PROFILE_OPTS),
          estimateGas: () => publicGasOf(call),
          send: () => fpcSend(call, lender),
        },
      ]);
      await refresh();
    } catch {
      // surfaced in the modal; stay on the page
    }
  };

  return (
    <Chrome tab="UNRUGD — loan book" url="unrugd.xyz/pool/loans" navActive="activity" persona="lender">
      <ProvingModal {...proving} onClose={closeProving} />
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
              Pool / Loan book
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
              Every loan, no terms.
            </h1>
          </div>
          <GhostBtn onClick={() => nav('/pool')}>Back to pool</GhostBtn>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <SectionOpener label={`Active book · ${loans?.length ?? '…'} loan${loans?.length === 1 ? '' : 's'}`} />
          <p
            style={{
              fontFamily: F.text,
              fontSize: 12,
              color: T.stone,
              lineHeight: 1.5,
              margin: 0,
              maxWidth: 560,
            }}
          >
            Principal, rate and schedule are private to each borrower. This is the public mirror the
            contract maintains: the loan id, when its next payment is due, and its standing — enough
            for the pool to detect lateness without learning anything else.
          </p>

          {/* header row */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '110px 1fr 210px 100px 130px',
              gap: 16,
              padding: '8px 12px',
              borderBottom: `1px solid ${T.rule}`,
              fontFamily: F.mono,
              fontSize: 10,
              color: T.stone,
              letterSpacing: '0.10em',
              textTransform: 'uppercase',
            }}
          >
            <span>loan</span>
            <span>loan id</span>
            <span>next payment due</span>
            <span>standing</span>
            <span>action</span>
          </div>

          {loans === null ? (
            <div style={{ padding: '18px 12px', fontFamily: F.mono, fontSize: 11, color: T.stone }}>
              {readFailed ? 'live read failed — see console' : 'reading the book…'}
            </div>
          ) : loans.length === 0 ? (
            <div style={{ padding: '18px 12px', fontFamily: F.mono, fontSize: 11, color: T.stone, lineHeight: 1.6 }}>
              {supported === false
                ? 'this deployment predates the loan book — clear the cached addresses (localStorage key unrugd.addresses.v1) to redeploy, then draw a loan'
                : 'no loans drawn yet — loans appear here the moment a borrower draws down'}
            </div>
          ) : (
            loans.map((l) => {
              const pastDue = l.nextPaymentTs > 0 && l.nextPaymentTs < nowSec;
              const overdue = l.status === 'on-track' && pastDue;
              // With the contract's demo flag on, the time gates are skipped — buttons enable on
              // status alone. Otherwise mirror the contract: late needs past-due, default needs
              // the 30-day grace elapsed.
              const lateable = l.status === 'on-track' && (TIME_CHECKS_DISABLED || pastDue);
              const defaultable =
                l.status === 'late' &&
                (TIME_CHECKS_DISABLED ||
                  (l.nextPaymentTs > 0 && nowSec > l.nextPaymentTs + DEFAULT_GRACE_SECS));
              const graceEndsAt = fmtDueTime(l.nextPaymentTs + DEFAULT_GRACE_SECS);
              return (
                <div
                  key={l.loanIdHex}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '110px 1fr 210px 100px 130px',
                    gap: 16,
                    padding: '13px 12px',
                    borderBottom: `1px solid ${T.ruleSoft}`,
                    alignItems: 'center',
                  }}
                >
                  <span style={{ fontFamily: F.sans, fontSize: 14, fontWeight: 500, color: T.text }}>
                    {l.displayId}
                  </span>
                  <span
                    style={{
                      fontFamily: F.mono,
                      fontSize: 11,
                      color: T.stone,
                      letterSpacing: '0.02em',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                    title={l.loanIdHex}
                  >
                    {l.loanIdHex}
                  </span>
                  <span style={{ fontFamily: F.mono, fontSize: 12, color: overdue ? '#b3403a' : T.text }}>
                    {l.status === 'closed' ? 'settled' : fmtDueTime(l.nextPaymentTs)}
                    {overdue ? ' · overdue' : ''}
                  </span>
                  <span
                    style={{
                      fontFamily: F.mono,
                      fontSize: 10,
                      letterSpacing: '0.08em',
                      textTransform: 'uppercase',
                      color: STATUS_COLOR[l.status],
                    }}
                  >
                    {l.status}
                    {/* Whether a strike was armed at draw_down. A loan with no armed strike (drawn
                        before the strike feature / on a stale deploy) will mark defaulted but file
                        NO strike -- this is the usual reason a default doesn't dent the score. */}
                    {!l.strikeArmed && l.status !== 'closed' && (
                      <span
                        title="no strike armed at draw-down (pre-feature loan) — marking default will not file a strike"
                        style={{ display: 'block', color: T.stone, fontSize: 9, marginTop: 2, textTransform: 'none' }}
                      >
                        no strike armed
                      </span>
                    )}
                  </span>
                  <span>
                    {l.status === 'on-track' ? (
                      <GhostBtn
                        onClick={() => lateable && markLoan(l, 'late')}
                        disabled={!lateable}
                        title={lateable ? 'flag this loan as late' : 'not overdue yet'}
                        style={{ padding: '6px 12px', fontSize: 11, opacity: lateable ? 1 : 0.4 }}
                      >
                        Mark late
                      </GhostBtn>
                    ) : l.status === 'late' ? (
                      <GhostBtn
                        onClick={() => defaultable && markLoan(l, 'default')}
                        disabled={!defaultable}
                        title={
                          defaultable
                            ? 'flag this loan as defaulted'
                            : `in the 30-day grace period - defaultable after ${graceEndsAt}`
                        }
                        style={{ padding: '6px 12px', fontSize: 11, opacity: defaultable ? 1 : 0.4 }}
                      >
                        Mark default
                      </GhostBtn>
                    ) : null}
                  </span>
                </div>
              );
            })
          )}
        </div>
      </div>
    </Chrome>
  );
}
