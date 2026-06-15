import { useState } from 'react';
import { ZKPassportQRCode } from '@zkpassport/ui/react';
import '@zkpassport/ui/styles.css';
import type { ProofResult } from '@zkpassport/sdk';
import { T, F } from '@/tokens';
import { GhostBtn } from './GhostBtn';
import { PrimaryBtn } from './PrimaryBtn';
import {
  ZKPASSPORT_SCOPE,
  buildPersonhoodQuery,
  captureResult,
  disclosedFullName,
  namesMatch,
  type ZkPassportCapture,
} from '@/data/zkpassport';
import { verifyOnDevice } from '@/data/zkpassportVerify';

/* zkPassport personhood — modal, mirroring the Plaid flow (Connect → Generate proof):
 *   1. CONNECT: scan a passport via the ZKPassport QR (dev mode = a mock ZKR passport in the app).
 *      The SDK returns the standard sub-proofs (captured to console/localStorage).
 *   2. GENERATE PROOF: verify all 5 sub-proofs CLIENT-SIDE, in the browser (no server, no on-chain —
 *      ZKPassport's bb 4.2.0 proofs can't be re-verified by this stack's bb 5.0.0 verifier). Then the
 *      disclosed name is matched against the Plaid holder name (if known). Personhood is a client-side
 *      gate — nothing is recorded on-chain. See data/zkpassportVerify.ts for the honest trust note.
 *
 * Styled like BankProofInfoModal / ProvingModal (fixed overlay + centered card). */
export function ZkPassportModal({
  open,
  onClose,
  onVerified,
  expectedName,
}: {
  open: boolean;
  onClose: () => void;
  // Called with the disclosed full name once the proofs verify client-side (no on-chain tx).
  onVerified?: (name: string) => void;
  // The Plaid-disclosed holder name, if already captured. When present, the disclosed passport name
  // is matched against it here for immediate feedback; otherwise the match runs later (at bank capture).
  expectedName?: string;
}) {
  const [capture, setCapture] = useState<ZkPassportCapture | null>(null);
  const [rawProofs, setRawProofs] = useState<ProofResult[] | null>(null);
  const [disclosedName, setDisclosedName] = useState<string>('');
  const [phase, setPhase] = useState<'connect' | 'generate' | 'verifying' | 'done'>('connect');
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const verify = async () => {
    if (!rawProofs) return;
    setError(null);
    setPhase('verifying');
    try {
      // Verify the 5 proofs CLIENT-SIDE, right here in the browser (not a server, not on-chain — the
      // bb version mismatch means the contract can't re-verify; personhood is a client-side gate).
      const v = await verifyOnDevice(rawProofs);
      if (!v.verified) {
        setError(v.error ?? 'verification failed');
        setPhase('generate');
        return;
      }
      // Cross-check: the disclosed passport name must equal the Plaid holder name. If Plaid isn't
      // captured yet, defer — the app re-checks at bank capture / before the on-chain attestation.
      if (expectedName && !namesMatch(disclosedName, expectedName)) {
        setError(`passport name "${disclosedName}" doesn't match your bank name "${expectedName}"`);
        setPhase('generate');
        return;
      }
      setPhase('done');
      onVerified?.(disclosedName);
    } catch (e) {
      setError((e as Error).message);
      setPhase('generate');
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(42,26,10,0.55)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
        zIndex: 1000,
      }}
    >
      <div
        style={{
          width: 'min(460px, 94vw)',
          border: `1px solid ${T.text}`,
          background: T.bg,
          padding: 28,
          boxShadow: '0 24px 60px rgba(42,26,10,0.35)',
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
        }}
      >
        <div style={{ fontFamily: F.mono, fontSize: 10, color: T.stone, letterSpacing: '0.14em', textTransform: 'uppercase' }}>
          Identity · ZKPassport
        </div>
        <h2 style={{ fontFamily: F.serif, fontWeight: 300, fontSize: 34, lineHeight: 0.98, letterSpacing: '-0.03em', margin: '0 0 4px', color: T.text }}>
          {phase === 'done' ? 'Personhood verified.' : phase === 'connect' ? 'Scan your passport.' : 'Generate your proof.'}
        </h2>

        {/* Step 1 — CONNECT (scan) */}
        {phase === 'connect' && (
          <>
            <p style={{ fontFamily: F.text, fontSize: 13, color: T.stone, lineHeight: 1.5, margin: 0 }}>
              Scan with the ZKPassport app (dev mode). We prove personhood, age 18+, and your name —
              nothing else is revealed.
            </p>
            <ZKPassportQRCode
              name="UNRUGD"
              purpose="Prove personhood (age 18+, name) for your UNRUGD account"
              scope={ZKPASSPORT_SCOPE}
              devMode
              query={buildPersonhoodQuery}
              onResult={(response) => {
                try {
                  setCapture(captureResult(response));
                  setRawProofs(response.proofs);
                  setDisclosedName(disclosedFullName(response.result));
                  setPhase('generate');
                } catch (e) {
                  setError((e as Error).message);
                }
              }}
            />
          </>
        )}

        {/* Step 2 — GENERATE PROOF (client-side verification, no on-chain tx) */}
        {(phase === 'generate' || phase === 'verifying') && (
          <>
            <div
              style={{
                border: `1px solid ${T.rule}`,
                background: T.cardBg,
                padding: '12px 14px',
                fontFamily: F.mono,
                fontSize: 11,
                color: T.stone,
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
              }}
            >
              <span style={{ color: T.text, fontFamily: F.sans, fontWeight: 600, fontSize: 13 }}>
                ✓ Passport scanned — {capture?.proofs.length ?? 0} proofs captured
              </span>
              <span>We'll verify all {capture?.proofs.length ?? 0} on this device — no server, nothing on-chain.</span>
              {disclosedName && <span>Name disclosed: {disclosedName}</span>}
            </div>
            <PrimaryBtn onClick={() => void verify()}>
              {phase === 'verifying' ? 'Verifying…' : 'Generate proof'}
            </PrimaryBtn>
          </>
        )}

        {/* Done */}
        {phase === 'done' && (
          <div style={{ fontFamily: F.mono, fontSize: 12, color: T.accent }}>
            ✓ Personhood verified on this device{disclosedName ? ` · ${disclosedName}` : ''}
          </div>
        )}

        {error && <div style={{ fontFamily: F.mono, fontSize: 11, color: T.alert, wordBreak: 'break-all' }}>{error}</div>}

        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 4 }}>
          <GhostBtn onClick={onClose}>{phase === 'done' ? 'Done' : 'Cancel'}</GhostBtn>
        </div>
      </div>
    </div>
  );
}
