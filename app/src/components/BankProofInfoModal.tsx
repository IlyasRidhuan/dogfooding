import { T, F } from '@/tokens';
import { GhostBtn } from './GhostBtn';
import { PrimaryBtn } from './PrimaryBtn';
import type { TierWitness } from '@/data/plaid';
import type { CaptureDisplay } from '@/data/captureWitness';

/** Truncate a 0x-prefixed hex string (e.g. the relay pubkey) for display. */
const truncHexStr = (hex: string): string => {
  const clean = hex.startsWith('0x') ? hex.slice(2) : hex;
  if (clean.length <= 14) return `0x${clean}`;
  return `0x${clean.slice(0, 8)}…${clean.slice(-6)}`;
};

/* Step 1 of the Bank Link proof, styled like the ProvingModal: shows the data retrieved over
 * the relay-tunnelled TLS session (account-holder name, credit limit) that the proof will attest,
 * plus the real trust anchor — the key-blind relay's secp256k1 attestation over {host, record
 * commitments, time}. There is NO server-cert chain in this trust model: the circuit verifies the
 * relay's signature, not a TLS cert. "Prove" hands off to the standard ProvingModal.
 *
 * `display` carries the REAL captured values (decrypted name/limit + relay attestation); it's null
 * until a capture completes (pre-capture state shows "pending capture"). */
export function BankProofInfoModal({
  open,
  witness,
  display,
  onClose,
  onProve,
}: {
  open: boolean;
  witness: TierWitness | null;
  display: CaptureDisplay | null;
  onClose: () => void;
  onProve: () => void;
}) {
  if (!open) return null;

  const captured = display !== null;
  const pending = '— pending capture';
  const holder = display?.name || pending;
  const limit =
    display?.limit !== undefined && display.limit !== ''
      ? `$${Number(display.limit).toLocaleString()}`
      : pending;
  const source = display?.host ? `https://${display.host}/identity/get` : witness?.url ?? pending;
  const hostPin = display?.host ?? pending;
  const relay =
    display?.relayPubkey
      ? `${truncHexStr(display.relayPubkey)}${display.relayAlg ? ` · ${display.relayAlg}` : ''}`
      : pending;
  const records =
    display?.nRecords !== undefined ? `${display.nRecords} TLS record${display.nRecords === 1 ? '' : 's'}` : pending;
  const capturedAt =
    display?.time !== undefined ? new Date(Number(display.time) * 1000).toLocaleString() : pending;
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
        }}
      >
        <div
          style={{
            fontFamily: F.mono,
            fontSize: 10,
            color: T.stone,
            letterSpacing: '0.14em',
            textTransform: 'uppercase',
          }}
        >
          Bank credit · zkTLS
        </div>
        <h2
          style={{
            fontFamily: F.serif,
            fontWeight: 300,
            fontSize: 34,
            lineHeight: 0.98,
            letterSpacing: '-0.03em',
            margin: '8px 0 20px',
            color: T.text,
          }}
        >
          What we'll prove
        </h2>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <Row label="Account holder" value={holder} />
          <Row label="Credit limit" value={limit} />
          <Row
            label="Proving"
            value={witness ? `limit ≥ $${Number(witness.min_credit_limit).toLocaleString()}` : '—'}
          />
        </div>

        <div style={{ height: 1, background: T.rule, margin: '20px 0 14px' }} />
        <div
          style={{
            fontFamily: F.mono,
            fontSize: 10,
            letterSpacing: '0.14em',
            textTransform: 'uppercase',
            color: T.stone,
            marginBottom: 12,
          }}
        >
          zkTLS session · relay-attested
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <Row label="Source" value={source} mono />
          <Row label="Host pin" value={hostPin} mono />
          <Row label="Records attested" value={records} />
          <Row label="Captured at" value={capturedAt} />
          <Row label="Attestor sig" value={relay} mono />
        </div>

        <div style={{ height: 1, background: T.rule, margin: '20px 0 14px' }} />
        <div style={{ fontFamily: F.text, fontSize: 12, lineHeight: 1.5, color: T.stone }}>
          {captured
            ? 'Captured over a key-blind relay that performs the real TLS handshake to the pinned host and signs ' +
              "the encrypted record commitments."
            : 'Capturing the credit record over the key-blind relay… values appear once the relay returns its ' +
              'signed attestation.'}
        </div>

        <div style={{ marginTop: 18, display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <GhostBtn onClick={onClose}>Cancel</GhostBtn>
          <PrimaryBtn onClick={onProve} disabled={!witness}>
            Prove
          </PrimaryBtn>
        </div>
      </div>
    </div>
  );
}

function Row({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'baseline' }}>
      <span style={{ fontFamily: F.text, fontSize: 12, color: T.stone, whiteSpace: 'nowrap' }}>{label}</span>
      <span
        style={{
          fontFamily: mono ? F.mono : F.sans,
          fontSize: mono ? 11 : 13,
          fontWeight: mono ? 400 : 500,
          color: T.text,
          textAlign: 'right',
          wordBreak: 'break-all',
          minWidth: 0,
        }}
      >
        {value}
      </span>
    </div>
  );
}
