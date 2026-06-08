import { useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Fr } from '@aztec/aztec.js/fields';
import { T, F } from '@/tokens';
import {
  BankProofInfoModal,
  Chrome,
  GhostBtn,
  PlaidConnectButton,
  ProvingModal,
  Solid,
  Stepper,
  StepFooter,
} from '@/components';
import { PROOF_ROWS } from '@/data/fixtures';
import { attest } from '@/data/plaid';
import { proveCreditTier } from '@/data/proveCredit';
import { saveBankAttestation, loadBankAttestation } from '@/data/proofStore';
import { useApplicationState } from '@/state/ApplicationState';
import { useAztec } from '@/aztec/AztecProvider';
import { useProvingFlow } from '@/aztec/useProvingFlow';
import tierTree from '@/aztec/tierTree.json';

// Profiling options for the on-chain submission tx — enumerate circuits without proving.
const SUBMIT_PROFILE_OPTS = { profileMode: 'full', skipProofGeneration: true } as const;

// plaid_credit_check tier circuit size (all tiers ~equal) — for the proving-modal gate display.
const PLAID_PROOF_GATES = 83_863;

export function O3GenerateProofs() {
  const nav = useNavigate();
  const {
    pickedOptional,
    bankSessionId,
    setBankSessionId,
    bankWitness,
    setBankWitness,
    bankProof,
    setBankProof,
  } = useApplicationState();

  const { reputation, accounts } = useAztec();

  // Drive the credit proof through the same proving UX as the loan/deposit flows.
  const { state: proving, run: runProving, close: closeProving } = useProvingFlow();
  const proofRunning = proving.phase === 'simulating' || proving.phase === 'proving';
  // Step 1 of the bank proof: the "what we'll prove" info modal (opened by Generate proof).
  const [infoOpen, setInfoOpen] = useState(false);
  // True while the active proving flow is the on-chain attestation submit (vs. local proof gen),
  // so the modal's close handler knows to advance to the result screen on success.
  const submittingRef = useRef(false);

  // On connect: remember the session, then fetch the attestation witness (name, limit, tier
  // + proving inputs) — the proof inputs.
  const onBankConnected = (sessionId: string) => {
    setBankSessionId(sessionId);
    attest(sessionId)
      .then(setBankWitness)
      .catch((e) => console.error('attestation failed:', (e as Error).message));
  };

  // Per-row proof generation via the standard ProvingModal: one operation whose single circuit
  // is plaid_credit_check, proven on-device. Other evidence rows plug in their own proofs the
  // same way (e.g. the zkPassport identity proof, not yet implemented).
  const generateBankProof = async () => {
    if (!bankWitness) return;
    const threshold = Number(bankWitness.min_credit_limit).toLocaleString();
    try {
      await runProving('Bank credit proof', [
        {
          label: `Bank credit · limit ≥ $${threshold}`,
          visibility: 'private',
          profile: async () => ({
            executionSteps: [{ functionName: 'plaid_credit_check', gateCount: PLAID_PROOF_GATES }],
          }),
          send: async () => {
            const proof = await proveCreditTier(bankWitness);
            setBankProof(proof);
            // Persist the submission-ready artifacts so they survive a reload and can be retrieved
            // when "Continue when ready" submits the attestation on-chain.
            await saveBankAttestation({
              tier: proof.tier,
              publicInputs: proof.publicInputs,
              vkFields: proof.vkFields,
              proofFields: proof.proofFields,
              vkHash: proof.vkHash,
            });
            return proof;
          },
        },
      ]);
    } catch {
      // surfaced in the modal
    }
  };

  // "Continue when ready": retrieve the stored bank proof from IndexedDB and submit it to the
  // reputation contract's new_attestation (which runs the in-circuit recursive UltraHonk verify +
  // tier-membership check), shown through the same ProvingModal as the other flows. Returns
  // whether a submission was started.
  const submitBankAttestation = async (): Promise<boolean> => {
    const rec = await loadBankAttestation();
    if (!rec) return false;
    const tier = tierTree.tiers.find((t) => t.threshold === rec.tier);
    if (!tier) throw new Error(`no tier-tree entry for tier ${rec.tier}`);

    const borrower = accounts.borrower;

    // No block-mining needed here: the deploy flow already mined blocks past the tier-root delay,
    // so the root is effective for the private membership read and this tx lands in the next slot
    // within the delay's inclusion window.
    const call = reputation.methods.new_attestation(
      Fr.fromHexString(rec.publicInputs[0]), // secret_reputation_id == public_inputs[0] (owner_id)
      tierTree.sourceId, //                     reputation_source_id (u16)
      BigInt(tier.score), //                    score (u128) — committed in the tier leaf
      rec.vkFields.map(Fr.fromHexString), //    vk (UltraHonkVerificationKey, 115 fields)
      rec.proofFields.map(Fr.fromHexString), // proof (UltraHonkZKProof, 500 fields)
      rec.publicInputs.map(Fr.fromHexString), // public_inputs ([Field; 3])
      Fr.fromHexString(tier.vkHash), //         key_hash — the tier's committed VK hash
      new Fr(BigInt(tier.leafIndex)), //        leaf_index
      tier.siblingPath.map(Fr.fromHexString), // sibling_path ([Field; 8])
    );

    submittingRef.current = true;
    await runProving('Submitting bank attestation', [
      {
        label: 'Reputation · verify attestation',
        visibility: 'private', // private call: recursive verify + tier membership, emits a nullifier + note
        profile: () => call.profile({ ...SUBMIT_PROFILE_OPTS, from: borrower.address }),
        send: () => call.send({ from: borrower.address }),
      },
    ]);
    return true;
  };

  const handleContinue = async () => {
    // No bank proof generated -> proceed straight to the result as before.
    if (!bankProof) {
      nav('/apply/result');
      return;
    }
    try {
      const submitted = await submitBankAttestation();
      if (!submitted) nav('/apply/result');
    } catch {
      // surfaced in the modal; stay on the page (submittingRef stays set; only nav on 'done')
    }
  };

  // Modal dismiss: for the submit flow, advance to the result once the tx is confirmed; otherwise
  // (local proof gen) just close and stay.
  const onProvingClose = () => {
    const advance = submittingRef.current && proving.phase === 'done';
    submittingRef.current = false;
    closeProving();
    if (advance) nav('/apply/result');
  };

  /* Identity is always proven; optional rows follow whatever was picked on O2,
   * rendered in their canonical SOURCES order. */
  const rows = useMemo(() => {
    const keep = new Set(['identity', ...pickedOptional]);
    return PROOF_ROWS.filter((r) => keep.has(r.key));
  }, [pickedOptional]);

  // The bank row counts as "ready" only once connected (it gates on the Plaid Link below).
  const done = rows.filter((r) => (r.key === 'bank' ? bankProof !== null : r.status === 'ready')).length;
  return (
    <Chrome tab="UNRUGD — generate proofs" url="unrugd.xyz/apply/proofs" navActive="borrow">
      <Stepper active={2} />
      <div
        style={{
          flex: 1,
          padding: '32px 48px 80px',
          display: 'grid',
          gridTemplateColumns: '280px 1fr',
          gap: 56,
          position: 'relative',
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <h2
            style={{
              fontFamily: F.serif,
              fontWeight: 300,
              fontSize: 40,
              lineHeight: 0.95,
              letterSpacing: '-0.03em',
              margin: 0,
              color: T.text,
            }}
          >
            Generate the proofs.
          </h2>
          <p style={{ fontFamily: F.text, fontSize: 14, color: T.stone, lineHeight: 1.5, margin: 0 }}>
            For each source you picked, UNRUGD produces a private proof on this device. Nothing leaves your machine
            until you sign the loan.
          </p>
          <p
            style={{
              fontFamily: F.mono,
              fontSize: 11,
              color: T.stone,
              lineHeight: 1.6,
              margin: 0,
              letterSpacing: '0.04em',
            }}
          >
            {done} of {rows.length} ready · ≈2 min remaining
          </p>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column' }}>
          {rows.map((r) => {
            const isBank = r.key === 'bank';
            const bankConnected = isBank && bankSessionId !== null;
            const highlight = isBank ? bankProof !== null : r.status === 'ready';
            const readyBadge = (
              <span
                style={{
                  fontFamily: F.mono,
                  fontSize: 10,
                  letterSpacing: '0.08em',
                  textTransform: 'uppercase',
                  color: T.accent,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                <Solid size={6} color={T.accent} /> ready
              </span>
            );
            const computingBadge = (
              <span
                style={{
                  fontFamily: F.mono,
                  fontSize: 10,
                  color: T.stone,
                  letterSpacing: '0.06em',
                  textTransform: 'uppercase',
                }}
              >
                computing
              </span>
            );
            return (
              <div
                key={r.name}
                style={{
                  display: 'grid',
                  gridTemplateColumns: '170px 1fr 200px 140px',
                  alignItems: 'center',
                  gap: 16,
                  padding: '13px 12px',
                  borderBottom: `1px solid ${T.ruleSoft}`,
                  background: highlight ? T.statusBg : 'transparent',
                }}
              >
                <span style={{ fontFamily: F.sans, fontSize: 14, fontWeight: 500, color: T.text }}>{r.name}</span>
                <span style={{ fontFamily: F.mono, fontSize: 11, color: T.stone, letterSpacing: '0.04em' }}>
                  via {r.via}
                </span>
                <span style={{ fontFamily: F.mono, fontSize: 11, color: T.stone }}>
                  {isBank ? (
                    bankProof ? 'proof ready' : bankConnected ? 'connected via Plaid' : 'connect your bank'
                  ) : r.status === 'running' ? (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                      <span
                        style={{
                          display: 'inline-block',
                          width: 60,
                          height: 4,
                          background: T.cardBg,
                          border: `1px solid ${T.rule}`,
                          position: 'relative',
                        }}
                      >
                        <span style={{ position: 'absolute', inset: 0, width: '73%', background: T.text }} />
                      </span>
                      {r.detail}
                    </span>
                  ) : (
                    r.detail
                  )}
                </span>
                <span style={{ display: 'flex', justifyContent: 'flex-end' }}>
                  {isBank ? (
                    !bankConnected ? (
                      <PlaidConnectButton onConnected={onBankConnected} />
                    ) : bankProof ? (
                      readyBadge
                    ) : proofRunning ? (
                      computingBadge
                    ) : (
                      <GhostBtn
                        onClick={() => setInfoOpen(true)}
                        disabled={!bankWitness}
                        style={{ padding: '6px 12px', fontSize: 11, whiteSpace: 'nowrap', opacity: bankWitness ? 1 : 0.5 }}
                      >
                        Generate proof
                      </GhostBtn>
                    )
                  ) : (
                    <>
                      {r.status === 'ready' && readyBadge}
                      {r.status === 'running' && computingBadge}
                      {r.status === 'upload' && <GhostBtn style={{ padding: '6px 12px', fontSize: 11 }}>Upload</GhostBtn>}
                      {r.status === 'waiting' && <GhostBtn style={{ padding: '6px 12px', fontSize: 11 }}>Remind</GhostBtn>}
                    </>
                  )}
                </span>
              </div>
            );
          })}
          <div
            style={{
              marginTop: 14,
              border: `1px dashed ${T.rule}`,
              padding: '16px 20px',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              fontFamily: F.mono,
              fontSize: 11,
              color: T.stone,
              letterSpacing: '0.04em',
            }}
          >
            <span>Drop PDFs or images here to fulfil any "upload" row — proven locally, never uploaded.</span>
            <GhostBtn style={{ padding: '6px 12px', fontSize: 11 }}>Browse files</GhostBtn>
          </div>
        </div>
      </div>
      <StepFooter
        status="Quote so far $18,400 · 7.4% APR · raises as more proofs land"
        primary="Continue when ready"
        onPrimary={handleContinue}
        onSecondary={() => nav('/apply/sources')}
      />
      <BankProofInfoModal
        open={infoOpen}
        witness={bankWitness}
        onClose={() => setInfoOpen(false)}
        onProve={() => {
          setInfoOpen(false);
          generateBankProof();
        }}
      />
      <ProvingModal {...proving} onClose={onProvingClose} />
    </Chrome>
  );
}
