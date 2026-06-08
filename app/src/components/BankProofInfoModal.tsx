import { T, F } from '@/tokens';
import { GhostBtn } from './GhostBtn';
import { PrimaryBtn } from './PrimaryBtn';
import type { TierWitness } from '@/data/plaid';

const truncHex = (bytes: number[]): string => {
  const hex = bytes.map((b) => b.toString(16).padStart(2, '0')).join('');
  return `0x${hex.slice(0, 8)}…${hex.slice(-6)}`;
};

/* Step 1 of the Bank Link proof, styled like the ProvingModal: shows the data retrieved over
 * the TLS session (account-holder name, credit limit) that the proof will attest. "Prove" hands
 * off to the standard ProvingModal where the proof pathway runs. */
export function BankProofInfoModal({
  open,
  witness,
  onClose,
  onProve,
}: {
  open: boolean;
  witness: TierWitness | null;
  onClose: () => void;
  onProve: () => void;
}) {
  if (!open) return null;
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
          <Row label="Account holder" value={witness?.ownerName ?? '—'} />
          <Row label="Credit limit" value={witness ? `$${witness.limit.toLocaleString()}` : '—'} />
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
          zkTLS session
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <Row label="Source" value={witness?.url ?? '—'} mono />
          <Row label="Server cert" value={witness?.cert.cn ?? '—'} />
          <Row
            label="Issued by"
            value={
              witness?.cert.issuer
                ? `${witness.cert.issuer}${witness.cert.validTo ? ` · to ${witness.cert.validTo}` : ''}`
                : '—'
            }
          />
          <Row label="Attestor sig" value={witness ? truncHex(witness.signature) : '—'} mono />
        </div>

        <div style={{ height: 1, background: T.rule, margin: '20px 0 14px' }} />
        <div style={{ fontFamily: F.text, fontSize: 12, lineHeight: 1.5, color: T.stone }}>
          Retrieved over the TLS session above and shown only to you. The proof reveals neither
          value on-chain — only that the claim holds (the name travels as a commitment).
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
