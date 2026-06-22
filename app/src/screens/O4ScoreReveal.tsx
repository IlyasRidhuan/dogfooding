import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { T, F } from '@/tokens';
import { fpcProfile, fpcSend } from '@/aztec/fpc/feePayment';
import { Chrome, GhostBtn, PrimaryBtn, ProvingModal, SectionOpener, Stat, Stepper } from '@/components';
import { SOURCES } from '@/data/sources';
import { creditLimitForScore, scoreFromWeights, MAX_SCORE } from '@/data/creditScore';
import { UNRUGD_RATE } from '@/data/quote';
import { useApplicationState } from '@/state/ApplicationState';
import { useAztec } from '@/aztec/AztecProvider';
import { useProvingFlow } from '@/aztec/useProvingFlow';
import { useReputationSummary } from '@/aztec/useReputationSummary';

const PROFILE_OPTS = { profileMode: 'full', skipProofGeneration: true } as const;

// Max attainable source weight (all sources connected) — the score scales contributing weight into
// the FICO band against this ceiling.
const MAX_WEIGHTS = SOURCES.reduce((sum, s) => sum + s.weight, 0);

export function O4ScoreReveal() {
  const nav = useNavigate();
  const { pickedOptional } = useApplicationState();
  const {accounts, lending} = useAztec();
  const { state: proving, run: runProving, close: closeProving } = useProvingFlow();

  /* Identity + whatever was picked on O2, in canonical SOURCES order. */
  const contributing = useMemo(() => {
    const keep = new Set(['identity', ...pickedOptional]);
    return SOURCES.filter((s) => keep.has(s.key));
  }, [pickedOptional]);

  // Credit score from the contributing sources (FICO-style band). The CLAIMED score for
  // open_credit_line must equal the agency's record EXACTLY: sum of recorded score notes MINUS any
  // strikes (assert_score computes net = max(0, positive - strikes) and asserts equality). Prefer
  // the on-chain summary (recorded score + strikes); the weight-derived figure covers the gap
  // before the summary loads (and equals the recorded composite when no strikes exist).
  const { data: summary } = useReputationSummary();
  const weightScore = useMemo(
    () => scoreFromWeights(contributing.reduce((sum, s) => sum + s.weight, 0), MAX_WEIGHTS),
    [contributing]
  );
  const score =
    summary && summary.score !== null
      ? Math.max(0, summary.score - summary.strikeTotal)
      : weightScore;
  const limit = useMemo(() => creditLimitForScore(score), [score]);

  const remainingOptional = SOURCES.filter(
    (s) => s.key !== 'identity' && !pickedOptional.has(s.key)
  ).length;

  const openCreditLine = async () => {
    const borrower = accounts.borrower;
    // The subject was already registered + its score recorded in the agency on the previous step
    // (O3). Opening the line calls back into the agency to verify the score (net of strikes) before
    // minting the limit. Same id for both scopes (scoped hashing isn't implemented yet -> assert_linked
    // is a stub).
    const id = borrower.address;
    const openCall = lending.methods.open_credit_line(id, id, BigInt(score));
    try {
      await runProving('Open credit line', [
        {
          label: 'Open credit line',
          visibility: 'private', // mutates a private CreditLineNote; verifies the score via the agency
          profile: () => fpcProfile(openCall, borrower.address, PROFILE_OPTS),
          send: () => fpcSend(openCall, borrower.address),
        },
      ]);
    } catch {
      // surfaced in the modal; stay on the page
    }
  };

  // Move on to borrowing once the user dismisses a successful proof.
  const onProvingClose = () => {
    const done = proving.phase === 'done';
    closeProving();
    if (done) nav('/borrow');
  };

  return (
    <Chrome tab="UNRUGD — your offer" url="unrugd.xyz/apply/result" navActive="borrow">
      <ProvingModal {...proving} onClose={onProvingClose} />
      <Stepper active={3} done />
      <div style={{ flex: 1, padding: '34px 48px', position: 'relative' }}>
        <h2
          style={{
            fontFamily: F.serif,
            fontWeight: 300,
            fontSize: 44,
            lineHeight: 0.95,
            letterSpacing: '-0.03em',
            margin: '0 0 26px',
            color: T.text,
          }}
        >
          Here's what we can offer.
        </h2>
        <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 1fr', gap: 44 }}>
          <div style={{ border: `1px solid ${T.text}`, background: T.cardBg, padding: 28 }}>
            <div
              style={{
                fontFamily: F.mono,
                fontSize: 10,
                color: T.stone,
                letterSpacing: '0.10em',
                textTransform: 'uppercase',
                marginBottom: 8,
              }}
            >
              Approved limit
            </div>
            <div
              style={{
                fontFamily: F.serif,
                fontWeight: 300,
                fontSize: 104,
                lineHeight: 0.88,
                letterSpacing: '-0.05em',
                color: T.text,
              }}
            >
              ${limit.toLocaleString()}
            </div>
            <div style={{ marginTop: 18, display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 20 }}>
              <Stat label="flat rate" value={`${UNRUGD_RATE}%`} />
              <Stat label="max term" value="36 mo" />
              <Stat label="UNRUGD score" value={String(score)} />
            </div>
            <div style={{ marginTop: 26, display: 'flex', gap: 10 }}>
              <PrimaryBtn onClick={openCreditLine}>Open Credit Line</PrimaryBtn>
            </div>
          </div>
          <div>
            <SectionOpener label="What got you here" />
            <div style={{ display: 'flex', flexDirection: 'column', marginTop: 12 }}>
              {contributing.map((s) => (
                <div
                  key={s.key}
                  style={{
                    padding: '10px 0',
                    borderBottom: `1px solid ${T.ruleSoft}`,
                    display: 'grid',
                    gridTemplateColumns: '1fr 110px 30px',
                    alignItems: 'center',
                    gap: 12,
                  }}
                >
                  <span style={{ fontFamily: F.text, fontSize: 13, color: T.text }}>{s.name}</span>
                  <div
                    style={{
                      height: 6,
                      background: T.cardBg,
                      border: `1px solid ${T.rule}`,
                      position: 'relative',
                    }}
                  >
                    <div
                      style={{
                        position: 'absolute',
                        inset: 0,
                        width: `${s.weight * 11}%`,
                        background: T.accent,
                      }}
                    />
                  </div>
                  <span style={{ fontFamily: F.mono, fontSize: 11, color: T.stone, textAlign: 'right' }}>
                    +{s.weight}
                  </span>
                </div>
              ))}
            </div>
            {remainingOptional > 0 && (
              <div style={{ marginTop: 14, fontFamily: F.text, fontSize: 12, color: T.stone, lineHeight: 1.5 }}>
                Add {remainingOptional} more source{remainingOptional === 1 ? '' : 's'} to raise your limit toward $
                {creditLimitForScore(MAX_SCORE).toLocaleString()}.
              </div>
            )}
          </div>
        </div>
      </div>
    </Chrome>
  );
}
