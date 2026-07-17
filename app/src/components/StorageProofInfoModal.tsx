import { T, F } from '@/tokens';
import { GhostBtn, PrimaryBtn } from '@/components';
import { getStorageProofDisplay } from '@/data/storageProofContract';

/**
 * "What we'll prove" modal for the Morpho loan storage proof. Unlike the bank proof there's no in-page
 * proving step — the Aztec contract proves it as one tx — so this modal surfaces exactly what that tx
 * attests: the storage-trie LEAF (the borrower's packed Position word) and the proof chain that anchors
 * it (slot → storageRoot → stateRoot, at the public Morpho Blue contract). `onProve` sends the tx.
 */
export function StorageProofInfoModal({
  open,
  onClose,
  onAccept,
}: {
  open: boolean;
  onClose: () => void;
  onAccept: () => void;
}) {
  if (!open) return null;
  const d = getStorageProofDisplay();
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
        <div style={{ fontFamily: F.mono, fontSize: 10, color: T.stone, letterSpacing: '0.14em', textTransform: 'uppercase' }}>
          Morpho loan · Ethereum storage proof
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

        {/* The leaf — what stays PRIVATE (proven, never revealed on-chain). */}
        <div style={{ fontFamily: F.mono, fontSize: 10, letterSpacing: '0.14em', textTransform: 'uppercase', color: T.stone, marginBottom: 12 }}>
          Storage leaf · private
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <Row label="borrowShares" value={d.borrowShares} />
          <Row label="collateral" value={d.collateral} />
          <Row label="Slot key" value={d.slotKey} mono />
          <Row label="Leaf value" value={d.leafValue} mono />
        </div>

        <div style={{ height: 1, background: T.rule, margin: '20px 0 14px' }} />

        {/* The chain that anchors the leaf — PUBLIC (only the contract address is revealed on-chain). */}
        <div style={{ fontFamily: F.mono, fontSize: 10, letterSpacing: '0.14em', textTransform: 'uppercase', color: T.stone, marginBottom: 12 }}>
          Anchored to · public
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <Row label="Contract (Morpho Blue)" value={d.contract} mono />
          <Row label="Storage root" value={d.storageRoot} mono />
          <Row label="State root" value={d.stateRoot} mono />
          <Row label="MPT nodes" value={`${d.storageNodes} storage · ${d.accountNodes} account`} />
        </div>

        <div style={{ height: 1, background: T.rule, margin: '20px 0 14px' }} />
        <div style={{ fontFamily: F.text, fontSize: 12, lineHeight: 1.5, color: T.stone }}>
          The contract verifies the storage-trie path to this leaf privately (borrowShares/collateral
          never leave your device) and the account path publicly — proving the position exists at Morpho
          Blue at the pinned block, revealing only the contract. The proof runs on-chain when you
          continue.
        </div>

        <div style={{ marginTop: 18, display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <GhostBtn onClick={onClose}>Cancel</GhostBtn>
          <PrimaryBtn onClick={onAccept}>Accept</PrimaryBtn>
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
