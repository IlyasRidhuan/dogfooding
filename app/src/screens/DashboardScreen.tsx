import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { T, F, type LoanStatus } from '@/tokens';
import type { Loan } from '@/data/types';
import {
  Chrome,
  GhostBtn,
  KV,
  PrimaryBtn,
  ProgressDiamonds,
  SectionOpener,
  Stat,
  StatusBadge,
} from '@/components';
import { ALL_LOANS, REPUTATION } from '@/data/fixtures';
import { fetchActiveLoans, fetchReceipts, displayId, LoanStatusCode, type RawReceipt } from '@/data/loans';
import { getLatePayments, getLoanLabel } from '@/data/loanClientStore';
import { useAztec } from '@/aztec/AztecProvider';

export function DashboardScreen() {
  const nav = useNavigate();
  const { accounts, lending } = useAztec();
  // The borrower's real loans, read from the lending contract (null while loading). Falls back to
  // the seeded fixtures until the borrower has drawn any, and on read error.
  const [realLoans, setRealLoans] = useState<Loan[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetchActiveLoans(lending, accounts.borrower.address)
      .then((ls) => !cancelled && setRealLoans(ls))
      .catch((e) => {
        console.warn('[dashboard] failed to read loans:', (e as Error).message);
        if (!cancelled) setRealLoans(null);
      });
    return () => {
      cancelled = true;
    };
  }, [lending, accounts]);

  // Closed loans (paid-off): real repayment receipts only — no fixtures. Empty until the borrower
  // has settled a loan, in which case the section is omitted entirely.
  const [receipts, setReceipts] = useState<RawReceipt[]>([]);
  useEffect(() => {
    let cancelled = false;
    fetchReceipts(lending, accounts.borrower.address)
      .then((rs) => !cancelled && setReceipts(rs))
      .catch((e) => {
        console.warn('[dashboard] failed to read receipts:', (e as Error).message);
        if (!cancelled) setReceipts([]);
      });
    return () => {
      cancelled = true;
    };
  }, [lending, accounts]);

  // The seeded placeholder list shows only on a truly empty account. Once the borrower has any real
  // loans — active OR settled — drop the fixtures: active ones render below, settled ones in the
  // Closed loans section, and an all-paid-off borrower sees an empty active state, not fake loans.
  const loans: Loan[] =
    realLoans && realLoans.length > 0 ? realLoans : receipts.length > 0 ? [] : ALL_LOANS;

  // The featured ("Active loans") box shows whichever loan the user picks from the All loans list,
  // defaulting to the first. Undefined when there are no active loans (all settled).
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = loans.find((l) => l.id === selectedId) ?? loans[0];
  // Active = not yet settled (excludes paid + defaulted).
  const activeCount = loans.filter((l) => l.status !== 'paid' && l.status !== 'default').length;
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

            {selected ? (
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
                    №{selected.id} · {selected.label}
                  </div>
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
                    ${selected.principal.toLocaleString()}
                  </div>
                </div>
                <StatusBadge status={selected.status as LoanStatus} />
              </div>
              <div
                style={{
                  marginTop: 14,
                  display: 'grid',
                  gridTemplateColumns: 'repeat(4, 1fr)',
                  gap: 18,
                }}
              >
                <Stat label="paid" value={`$${selected.paidAmount.toLocaleString()}`} sub={`${selected.paymentsMade} of ${selected.paymentsTotal}`} />
                <Stat label="remaining" value={`$${selected.remaining.toLocaleString()}`} />
                <Stat label="next" value={selected.nextDueDate ? selected.nextDueDate.split(',')[0] : '—'} sub={`$${selected.monthlyPayment.toFixed(2)}`} />
                <Stat label="rate" value={`${selected.rate}%`} sub="fixed" />
              </div>
              <div style={{ marginTop: 14 }}>
                <ProgressDiamonds total={selected.paymentsTotal} paid={selected.paymentsMade} lateIndices={getLatePayments(selected.loanIdHex)} overdue={selected.status === 'late'} />
              </div>
              <div style={{ marginTop: 16 }}>
                <PrimaryBtn onClick={() => nav(`/loans/${selected.id}/pay`)}>Pay now</PrimaryBtn>
              </div>
            </div>
            ) : (
              <div style={{ border: `1px solid ${T.rule}`, padding: 22, background: T.cardBg }}>
                <div style={{ fontFamily: F.serif, fontSize: 24, fontWeight: 300, color: T.text }}>
                  No active loans
                </div>
                <div style={{ marginTop: 6, fontFamily: F.text, fontSize: 13, color: T.stone, lineHeight: 1.5 }}>
                  You're all paid up — settled loans are listed below.
                </div>
                <div style={{ marginTop: 16 }}>
                  <PrimaryBtn onClick={() => nav('/borrow')}>Borrow again</PrimaryBtn>
                </div>
              </div>
            )}
          </div>

          <div style={{ border: `1px solid ${T.rule}`, padding: 18 }}>
            <SectionOpener label="Your reputation" />
            <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginTop: 10 }}>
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
                {REPUTATION.score}
              </span>
              <span style={{ fontFamily: F.mono, fontSize: 11, color: T.stone, letterSpacing: '0.04em' }}>
                ↑ {REPUTATION.delta30d} / 30d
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
              <div style={{ height: '100%', width: '85%', background: T.text }} />
            </div>
            <div style={{ marginTop: 8, fontFamily: F.mono, fontSize: 10, color: T.stone, letterSpacing: '0.04em' }}>
              {REPUTATION.nextTierThreshold - REPUTATION.score} to score {REPUTATION.nextTierThreshold} · rate drops to{' '}
              {REPUTATION.nextTierRate}%
            </div>
            <div style={{ height: 1, background: T.ruleSoft, margin: '14px 0' }} />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <KV label="On-time payments" value={`${REPUTATION.onTimeCount} / ${REPUTATION.onTimeTotal}`} />
              <KV label="Sources connected" value={`${REPUTATION.sourcesConnected} of ${REPUTATION.sourcesTotal}`} />
              <KV label="Wallet age" value="4y 2mo" />
            </div>
            <div style={{ marginTop: 14 }}>
              <GhostBtn style={{ width: '100%', justifyContent: 'center', display: 'flex' }}>
                Add another source
              </GhostBtn>
            </div>
          </div>
        </div>

        {loans.length > 0 && (
        <div>
          <SectionOpener label="All loans" />
          <div style={{ display: 'flex', flexDirection: 'column', marginTop: 8 }}>
            {loans.map((l) => {
              const sub: string | undefined =
                l.status === 'default' ? l.defaultedOn : undefined;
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
                    background: l.id === selected?.id ? T.statusBg : 'transparent',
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
        )}

        {receipts.length > 0 && (
          <div>
            <SectionOpener label={`Closed loans · ${receipts.length}`} />
            <div style={{ display: 'flex', flexDirection: 'column', marginTop: 8 }}>
              {receipts.map((r) => {
                const id = displayId(r.loanIdHex);
                const cured = r.loanStatus === LoanStatusCode.CURED;
                return (
                  <div
                    key={id}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '90px 1.4fr 1fr 160px',
                      padding: '9px 0',
                      borderBottom: `1px solid ${T.ruleSoft}`,
                      fontSize: 13,
                      alignItems: 'center',
                      fontFamily: F.text,
                    }}
                  >
                    <span style={{ fontFamily: F.mono, fontSize: 11, color: T.stone }}>№{id}</span>
                    <span style={{ color: T.text }}>{getLoanLabel(r.loanIdHex) ?? 'Untitled loan'}</span>
                    <span style={{ fontFamily: F.serif, fontSize: 18, fontWeight: 300, color: T.text }}>
                      ${Number(r.totalRepaid).toLocaleString()}
                    </span>
                    <span style={{ justifySelf: 'end' }}>
                      <span
                        style={{
                          fontFamily: F.mono,
                          fontSize: 10,
                          letterSpacing: '0.08em',
                          textTransform: 'uppercase',
                          color: T.stone,
                          border: `1px solid ${T.rule}`,
                          background: T.statusBg,
                          padding: '2px 7px',
                        }}
                      >
                        {cured ? 'paid · was late' : 'paid off'}
                      </span>
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </Chrome>
  );
}
