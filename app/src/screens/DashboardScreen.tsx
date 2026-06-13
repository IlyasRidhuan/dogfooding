import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { T, F, type LoanStatus } from '@/tokens';
import {
  Chrome,
  GhostBtn,
  KV,
  PrimaryBtn,
  ProgressDiamonds,
  SectionOpener,
  Skeleton,
  Stat,
  StatusBadge,
} from '@/components';
import { ALL_LOANS, REPUTATION } from '@/data/fixtures';
import { contributingSources, IDENTITY_WEIGHT, MAX_WEIGHTS, SOURCES } from '@/data/sources';
import { MIN_SCORE, MAX_SCORE, scoreFromWeights } from '@/data/creditScore';
import { displayScore } from '@/data/reputation';
import { isFirstLoad } from '@/data/resourceCache';
import { useBorrowerLoans } from '@/data/useBorrowerLoans';
import { useApplicationState } from '@/state/ApplicationState';
import { useReputationSummary } from '@/aztec/useReputationSummary';

// The "next milestone" the reputation panel points at: +50 points on the real linear curve (there
// are no tiers and one flat product rate — only the limit moves with score).
const SCORE_STEP = 50;

export function DashboardScreen() {
  const nav = useNavigate();
  const { pickedOptional } = useApplicationState();

  // On-chain reputation figures (score notes, limit, payment counts); cached last-good across nav.
  const rep = useReputationSummary();
  const summary = rep.data;
  const loadingScore = isFirstLoad(rep);
  // Same score source as the reputation panels: recorded score note(s), else inverted from the
  // on-chain limit; fixture while loading, weight-derived estimate when nothing is on-chain yet.
  const contributing = contributingSources(pickedOptional);
  const weightScore = scoreFromWeights(
    contributing.reduce((sum, s) => sum + s.weight, 0),
    MAX_WEIGHTS,
  );
  const score = displayScore(summary, summary ? weightScore : REPUTATION.score);
  const sinceIdentityOnly = Math.max(0, score - scoreFromWeights(IDENTITY_WEIGHT, MAX_WEIGHTS));
  const targetScore = Math.min(MAX_SCORE, score + SCORE_STEP);
  const scorePct = Math.max(0, Math.min(1, (score - MIN_SCORE) / (MAX_SCORE - MIN_SCORE)));
  // On-time payments across active loans + repaid receipts; fixture only while the read is in flight.
  const paymentsOnTime = summary ? summary.paymentsOnTime : REPUTATION.onTimeCount;
  const paymentsMade = summary ? summary.paymentsMade : REPUTATION.onTimeTotal;
  const sourcesConnected = 1 + pickedOptional.size;
  // The borrower's real loans from the shared cache (survives navigation; polled for late/default
  // changes that originate on the lender side). null while the FIRST read is in flight -> skeleton;
  // once loaded, the seeded fixtures stand in ONLY when the borrower has drawn no loans (demo).
  const loansState = useBorrowerLoans();
  const realLoans = loansState.data;
  const loadingLoans = isFirstLoad(loansState);
  const loans = realLoans && realLoans.length > 0 ? realLoans : ALL_LOANS;

  // The featured ("Active loans") box shows whichever loan the user picks from the All loans list,
  // defaulting to the first.
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = loans.find((l) => l.id === selectedId) ?? loans[0];
  // Active = not yet settled (excludes paid + defaulted).
  const activeCount = loans.filter((l) => l.status !== 'paid' && l.status !== 'default').length;
  // Total interest over the life of the loan. Real loans carry it from the amortised schedule; the
  // seeded fixtures don't, so fall back to (payment × payments − principal).
  const totalInterest =
    selected.totalInterest ??
    Math.max(0, selected.monthlyPayment * selected.paymentsTotal - selected.principal);
  // Total amount borrowed + interest = the full amount repayable over the loan's life.
  const totalOwed = selected.totalOwed ?? selected.principal + totalInterest;
  return (
    <Chrome tab="UNRUGD — your loans" url="unrugd.xyz/loans" navActive="loans">
      <div
        style={{
          padding: '20px 48px 16px',
          display: 'flex',
          flexDirection: 'column',
          gap: 18,
          position: 'relative',
        }}
      >
        <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 26, alignItems: 'start' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <SectionOpener label={`Active loans · ${activeCount}`} />

            <div style={{ border: `1px solid ${T.text}`, padding: 18, background: T.cardBg }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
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
                    {loadingLoans ? <Skeleton width={150} height={10} /> : <>№{selected.id} · {selected.label}</>}
                  </div>
                  {loadingLoans ? (
                    <Skeleton width={180} height={40} style={{ marginTop: 4 }} />
                  ) : (
                    <div
                      style={{
                        fontFamily: F.serif,
                        fontSize: 44,
                        fontWeight: 300,
                        letterSpacing: '-0.04em',
                        lineHeight: 1,
                        marginTop: 4,
                        color: T.text,
                      }}
                    >
                      ${Math.round(totalOwed).toLocaleString()}
                    </div>
                  )}
                  <div
                    style={{
                      fontFamily: F.mono,
                      fontSize: 10,
                      color: T.stone,
                      letterSpacing: '0.04em',
                      marginTop: 5,
                    }}
                  >
                    {loadingLoans ? (
                      <Skeleton width={220} height={10} />
                    ) : (
                      <>${selected.principal.toLocaleString()} borrowed + ${Math.round(totalInterest).toLocaleString()} interest</>
                    )}
                  </div>
                </div>
                {!loadingLoans && <StatusBadge status={selected.status as LoanStatus} />}
              </div>
              <div
                style={{
                  marginTop: 14,
                  display: 'grid',
                  gridTemplateColumns: 'repeat(5, 1fr)',
                  gap: 14,
                }}
              >
                {loadingLoans ? (
                  [0, 1, 2, 3, 4].map((i) => <Skeleton key={i} width={56} height={30} />)
                ) : (
                  <>
                    <Stat label="paid" value={`$${selected.paidAmount.toLocaleString()}`} sub={`${selected.paymentsMade} of ${selected.paymentsTotal}`} />
                    <Stat label="remaining" value={`$${selected.remaining.toLocaleString()}`} />
                    <Stat
                      label="next payment"
                      value={selected.nextDueDate ? `$${selected.monthlyPayment.toFixed(2)}` : '—'}
                      sub={selected.nextDueDate ? selected.nextDueDate.split(',')[0] : 'settled'}
                    />
                    <Stat
                      label="interest"
                      value={`$${Math.round(totalInterest).toLocaleString()}`}
                      sub="over term"
                    />
                    <Stat label="rate" value={`${selected.rate}%`} sub="fixed" />
                  </>
                )}
              </div>
              <div style={{ marginTop: 14 }}>
                {loadingLoans ? (
                  <Skeleton width="100%" height={12} />
                ) : (
                  <ProgressDiamonds total={selected.paymentsTotal} paid={selected.paymentsMade} />
                )}
              </div>
              <div style={{ marginTop: 16 }}>
                <PrimaryBtn onClick={() => nav(`/loans/${selected.id}/pay`)}>Pay now</PrimaryBtn>
              </div>
            </div>
          </div>

          <div style={{ border: `1px solid ${T.rule}`, padding: 18 }}>
            <SectionOpener label="Your credit score" />
            <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginTop: 10 }}>
              {loadingScore ? (
                <Skeleton width={70} height={32} />
              ) : (
                <span
                  style={{
                    fontFamily: F.serif,
                    fontSize: 36,
                    fontWeight: 300,
                    letterSpacing: '-0.04em',
                    lineHeight: 1,
                    color: T.text,
                  }}
                >
                  {score}
                </span>
              )}
              <span style={{ fontFamily: F.mono, fontSize: 11, color: T.stone, letterSpacing: '0.04em' }}>
                {loadingScore ? <Skeleton width={120} height={11} /> : <>+{sinceIdentityOnly} since identity-only</>}
              </span>
            </div>
            <div
              style={{
                marginTop: 12,
                height: 4,
                background: T.ruleSoft,
                border: `1px solid ${T.rule}`,
              }}
            >
              <div style={{ height: '100%', width: `${loadingScore ? 0 : scorePct * 100}%`, background: T.text }} />
            </div>
            <div style={{ marginTop: 8, fontFamily: F.mono, fontSize: 10, color: T.stone, letterSpacing: '0.04em' }}>
              {loadingScore ? <Skeleton width={120} height={10} /> : <>{targetScore - score} to score {targetScore}</>}
            </div>
            <div style={{ height: 1, background: T.ruleSoft, margin: '14px 0' }} />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <KV label="On-time payments" value={loadingScore ? '—' : `${paymentsOnTime} / ${paymentsMade}`} />
              <KV label="Sources connected" value={`${sourcesConnected} of ${SOURCES.length}`} />
              {summary && summary.strikeCount > 0 && (
                <KV
                  label="Defaults"
                  value={`${summary.strikeCount} · −${summary.strikeTotal} pts`}
                />
              )}
            </div>
            <div style={{ marginTop: 14 }}>
              <GhostBtn style={{ width: '100%', justifyContent: 'center', display: 'flex' }}>
                Add another source
              </GhostBtn>
            </div>
          </div>
        </div>

        <div>
          <SectionOpener label="All loans" />
          <div style={{ display: 'flex', flexDirection: 'column', marginTop: 8 }}>
            {loadingLoans
              ? [0, 1, 2].map((i) => (
                  <div
                    key={i}
                    style={{
                      padding: '9px 0',
                      borderBottom: `1px solid ${T.ruleSoft}`,
                    }}
                  >
                    <Skeleton width="100%" height={20} />
                  </div>
                ))
              : loans.map((l) => {
              const sub: string | undefined =
                l.status === 'late' ? '4 days' : l.status === 'default' ? l.defaultedOn : undefined;
              return (
                <div
                  key={l.id}
                  onClick={() => setSelectedId(l.id)}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '90px 1.4fr 1fr 70px 70px 160px',
                    padding: '9px 0',
                    borderBottom: `1px solid ${T.ruleSoft}`,
                    fontSize: 13,
                    alignItems: 'center',
                    fontFamily: F.text,
                    cursor: 'pointer',
                    background: l.id === selected.id ? T.statusBg : 'transparent',
                  }}
                >
                  <span style={{ fontFamily: F.mono, fontSize: 11, color: T.stone }}>№{l.id}</span>
                  <span style={{ color: T.text }}>{l.label}</span>
                  <span style={{ fontFamily: F.serif, fontSize: 18, fontWeight: 300, color: T.text }}>
                    ${l.principal.toLocaleString()}
                  </span>
                  <span style={{ color: T.stone, fontFamily: F.mono, fontSize: 11 }}>
                    {l.termMonths >= 12 ? `${l.termMonths}mo` : `${l.termMonths * 30}d`}
                  </span>
                  <span style={{ color: T.stone, fontFamily: F.mono, fontSize: 11 }}>{l.rate}%</span>
                  <span style={{ justifySelf: 'end' }}>
                    <StatusBadge status={l.status as LoanStatus} sub={sub ?? null} size="sm" />
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </Chrome>
  );
}
