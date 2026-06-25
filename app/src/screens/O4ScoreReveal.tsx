import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { T, F } from '@/tokens';
import { Chrome, GhostBtn, PrimaryBtn, ProvingModal, SectionOpener, Stat, Stepper } from '@/components';
import { SOURCES } from '@/data/sources';
import { useApplicationState } from '@/state/ApplicationState';
import { useAztec } from '@/aztec/AztecProvider';
import { useProvingFlow } from '@/aztec/useProvingFlow';

const PROFILE_OPTS = { profileMode: 'full', skipProofGeneration: true } as const;

const PT_VALUE = 233;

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

  const limit = useMemo(
    () => contributing.reduce((sum, s) => sum + s.weight, 0) * PT_VALUE,
    [contributing]
  );

  const remainingOptional = SOURCES.filter(
    (s) => s.key !== 'identity' && !pickedOptional.has(s.key)
  ).length;

  const openCreditLine = async () => {
    const borrower = accounts.borrower;
    // We use the address as the ID for now, but it needs to be a zk-passport/reputation thing.
    // Store the offer shown above (sum of source weights * PT_VALUE) as the credit-line limit.
    const call = lending.methods.open_credit_line(borrower.address, BigInt(limit));
    try {
      await runProving('Open credit line', [
        {
          label: 'Open credit line',
          visibility: 'private', // mutates a private CreditLineNote
          profile: () => call.profile({ ...PROFILE_OPTS, from: borrower.address }),
          send: () => call.send({ from: borrower.address }),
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
              <Stat label="best rate" value="6.9%" />
              <Stat label="max term" value="36 mo" />
              <Stat label="UNRUGD score" value="724" />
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
                Add {remainingOptional} more source{remainingOptional === 1 ? '' : 's'} to raise your limit toward $42k.
              </div>
            )}
          </div>
        </div>
      </div>
    </Chrome>
  );
}
