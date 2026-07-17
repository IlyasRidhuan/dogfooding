import { useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Fr } from '@aztec/aztec.js/fields';
import { T, F } from '@/tokens';
import { fpcProfile, fpcSend } from '@/aztec/fpc/feePayment';
import {
  BankProofInfoModal,
  Chrome,
  GhostBtn,
  PlaidConnectButton,
  ProveSpinner,
  type ProvePhase,
  type ProveTimes,
  ProvingModal,
  Solid,
  StorageProofInfoModal,
  Stepper,
  StepFooter,
} from '@/components';
import { ZkPassportModal } from '@/components/ZkPassportModal';
import { namesMatch } from '@/data/zkpassport';
import { PROOF_ROWS } from '@/data/fixtures';
import { SOURCES } from '@/data/sources';
import { scoreFromWeights } from '@/data/creditScore';
import type { TierWitness } from '@/data/plaid';
import { fetchCapturedWitness, type CaptureDisplay } from '@/data/captureWitness';
import {
  proveCiphertextInPage,
  type CiphertextProof,
  type CiphertextWitness,
  type ProveStage,
} from '@/data/proveCiphertext';
import { saveBankAttestation, loadBankAttestation } from '@/data/proofStore';
import { loadStorageProofArgs, buildStorageProofCapsules } from '@/data/storageProofContract';
import { useApplicationState } from '@/state/ApplicationState';
import { useAztec } from '@/aztec/AztecProvider';
import { useProvingFlow } from '@/aztec/useProvingFlow';
import tierTree from '@/aztec/tierTree.json';
import { UNRUGD_RATE } from '@/data/quote';

// Profiling options for the on-chain submission tx — enumerate circuits without proving.
const SUBMIT_PROFILE_OPTS = { profileMode: 'full', skipProofGeneration: true } as const;

// Default tier intent on connect. The real limit/name come from the backend capture.
const DEFAULT_TIER = 100;

// Composite UNRUGD credit score: scales the contributing reputation-source weights into the FICO band.
const MAX_WEIGHTS = SOURCES.reduce((sum, s) => sum + s.weight, 0);
// Reputation source family the composite score is recorded under in the credit agency.
const CREDIT_SCORE_SOURCE_ID = 0;

// Supplies the tier + display fields the O3 UI needs (gate, threshold, info modal). The proving
// inputs (hash/signature/contents/...) are unused: the credit proof comes from the backend capture
// (the backend tunnels the authenticated Plaid call through the key-blind relay). The holder name +
// limit get filled in from the capture `display`.
function connectedTierStub(tier: number): TierWitness {
  return {
    tier,
    limit: 0,
    ownerName: 'verified in-circuit (relay-tunnelled)',
    account: { id: '', name: 'Plaid credit account' },
    url: 'https://sandbox.plaid.com/identity/get',
    cert: {},
    owner_id: '7',
    min_credit_limit: String(tier),
    hash: [],
    signature: [],
    data_hashes: [],
    contents: [],
    request_urls: [],
  };
}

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

  const { reputation, creditAgency, accounts, storageProof } = useAztec();

  // The composite credit score from the picked sources (FICO band). Recorded in the agency on
  // "Continue" so the next screen's open_credit_line can verify it.
  const score = useMemo(() => {
    const contributingWeight = SOURCES.filter(
      (s) => s.key === 'identity' || pickedOptional.has(s.key),
    ).reduce((sum, s) => sum + s.weight, 0);
    return scoreFromWeights(contributingWeight, MAX_WEIGHTS);
  }, [pickedOptional]);

  // Drive the on-chain attestation submit through the loan/deposit proving UX.
  const { state: proving, run: runProving, close: closeProving } = useProvingFlow();
  // The in-page zktls credit proof has its own stage spinner (witgen/proving/verifying), driven by
  // proveCiphertextInPage's real onStage events rather than a timer. null = not running.
  const [proveProgress, setProveProgress] = useState<{
    stage: ProveStage;
    phase: ProvePhase;
    error?: string;
    times?: ProveTimes;
  } | null>(null);
  const proofRunning =
    proving.phase === 'simulating' ||
    proving.phase === 'proving' ||
    proveProgress?.phase === 'proving';
  // On-chain row (Morpho borrower loan): the "Generate proof" button opens an info modal; "Accept"
  // there marks it accepted (no tx). The actual storage_proof tx (private storage path + enqueued
  // public account proof) runs as an op inside "Continue when ready".
  const [loanAccepted, setLoanAccepted] = useState(false);
  const [loanInfoOpen, setLoanInfoOpen] = useState(false);
  // zkPassport personhood (identity row): Connect → modal (scan → client-side verify, no on-chain tx).
  const [showZk, setShowZk] = useState(false);
  const [personhoodVerified, setPersonhoodVerified] = useState(false);
  // The name disclosed by the verified ZKPassport proof — cross-checked against the Plaid holder name.
  const [personhoodName, setPersonhoodName] = useState<string | null>(null);
  // Set when the verified passport name and the Plaid name disagree — blocks the bank proof.
  const [nameError, setNameError] = useState<string | null>(null);
  // Step 1 of the bank proof: the "what we'll prove" info modal (opened by Generate proof).
  const [infoOpen, setInfoOpen] = useState(false);
  // True while we're running the relay capture (before the info modal opens), so the button shows
  // a "capturing" state instead of letting the user re-click.
  const [capturing, setCapturing] = useState(false);
  // The REAL captured display values (decrypted holder name + limit + relay attestation), set after
  // a successful capture — this is what the info modal renders (null = pre-capture / pending).
  const [capturedDisplay, setCapturedDisplay] = useState<CaptureDisplay | null>(null);
  // The captured circuit witness, held between capture and prove so "Prove" doesn't re-fetch.
  const capturedWitnessRef = useRef<CiphertextWitness | null>(null);
  // True while the active proving flow is the on-chain attestation submit (vs. local proof gen),
  // so the modal's close handler knows to advance to the result screen on success.
  const submittingRef = useRef(false);

  // On connect: remember the session and set a lightweight tier intent. The credit data + proof come
  // from the blind-relay capture (zktls_credit_attestation); the Plaid Link connect itself uses the
  // backend's link-token flow.
  const onBankConnected = (sessionId: string) => {
    setBankSessionId(sessionId);
    setBankWitness(connectedTierStub(DEFAULT_TIER));
  };

  // Set + persist a finished bank proof so it survives a reload and can be retrieved when "Continue
  // when ready" submits the attestation on-chain.
  const persistBankProof = async (proof: CiphertextProof) => {
    setBankProof(proof);
    await saveBankAttestation({
      tier: proof.tier,
      publicInputs: proof.publicInputs,
      vkFields: proof.vkFields,
      proofFields: proof.proofFields,
      vkHash: proof.vkHash,
    });
  };

  // "Generate proof" -> run the relay capture FIRST, then open the in-app "what we'll prove" info
  // modal. On "Prove" there, the in-app ProvingModal runs the proof IN-PAGE (threaded, since the whole
  // app is cross-origin-isolated), persists it, and the main app continues with the on-chain submit.
  // No popup window.
  //
  // The BACKEND (the only holder of the Plaid creds) makes the authenticated /identity/get call
  // TUNNELLED through the independent key-blind relay; the relay signs the ciphertext commitment; the
  // backend merges it into the witness and returns { witness, display }. Secrets never reach the
  // browser. NEEDS the backend (app/server/backend.ts) + the SEPARATE relay (RELAY_RECORD_FORMAT=
  // tls12-gcm) + target running.
  const onGenerateProof = async () => {
    if (!bankWitness || capturing || proofRunning) return;
    setCapturing(true);
    try {
      const { witness, display } = await fetchCapturedWitness(bankSessionId ?? undefined);
      // Cross-check (zkPassport name == Plaid name): if the passport was already verified, its
      // disclosed name MUST equal the Plaid-disclosed holder name, else block the bank proof. (This
      // is the app-side enforcement of the personhood↔bank name bind — no on-chain contract does it.)
      if (personhoodName && !namesMatch(personhoodName, display.name)) {
        setNameError(
          `bank name "${display.name ?? '—'}" doesn't match your verified passport name "${personhoodName}"`,
        );
        return; // finally still clears `capturing`; we skip opening the prove modal
      }
      setNameError(null);
      // Derive the tier from the CAPTURED limit: prove the HIGHEST tier the limit clears (e.g. a $2500
      // limit clears $100 and $1000 → prove $1000 for the better reputation score), instead of always
      // the lowest. The tier selects the circuit bin AND must equal the witness's min_credit_limit
      // public input (each bin pins its MIN), so override the backend-baked default to match.
      const limitNum = display.limit ? Number(display.limit) : 0;
      const cleared = tierTree.tiers.map((t) => t.threshold).filter((thr) => limitNum >= thr);
      const tier = cleared.length ? Math.max(...cleared) : DEFAULT_TIER;
      capturedWitnessRef.current = { ...witness, min_credit_limit: String(tier) };
      setCapturedDisplay(display);
      // Reflect the real decrypted values + relay-attested host + derived tier in bankWitness too
      // (drives the "Proving limit ≥ $X" display + the proof tier); the proof reveals neither name nor
      // the exact limit on-chain — only that the limit clears the tier threshold.
      setBankWitness({
        ...bankWitness,
        tier,
        min_credit_limit: String(tier),
        ownerName: display.name || bankWitness.ownerName,
        limit: display.limit ? Number(display.limit) : bankWitness.limit,
        url: display.host ? `https://${display.host}/identity/get` : bankWitness.url,
      });
    } catch {
      // Capture failed: open the info modal anyway so its pending/error state is visible.
    } finally {
      setCapturing(false);
    }
    // Open the "what we'll prove" review; proving runs from its "Prove" action.
    setInfoOpen(true);
  };

  // In-app proof generation: threaded bb.js IN-PAGE (the whole app is cross-origin-isolated), driven
  // through the standard ProvingModal. The credit proof is the in-ZK zktls_credit_attestation circuit.
  const generateBankProof = async () => {
    const witness = capturedWitnessRef.current;
    if (!bankWitness || !witness) return;
    const tier = Number(bankWitness.min_credit_limit);
    // Stage-boundary timestamps -> per-step elapsed times. witgen spans encode..prove, proving spans
    // prove..verify, verifying spans verify..done. Timestamps captured in the onStage callback (which
    // fires exactly at each boundary), so the spinner can show each step's duration as it completes.
    const ts = { encode: 0, prove: 0, verify: 0 };
    setProveProgress({ stage: 'encode', phase: 'proving', times: {} });
    try {
      const proof = await proveCiphertextInPage(witness, tier, (stage) => {
        const now = performance.now();
        if (stage === 'encode') ts.encode = now;
        else if (stage === 'prove') ts.prove = now;
        else if (stage === 'verify') ts.verify = now;
        setProveProgress((p) => {
          const times = { ...(p?.times ?? {}) };
          if (stage === 'prove') times.witgen = ts.prove - ts.encode;
          else if (stage === 'verify') times.proving = ts.verify - ts.prove;
          return { stage, phase: 'proving', times };
        });
      });
      await persistBankProof(proof);
      const verifying = ts.verify ? performance.now() - ts.verify : undefined;
      setProveProgress((p) => ({
        stage: 'verify',
        phase: 'done',
        times: { ...(p?.times ?? {}), verifying },
      }));
    } catch (e) {
      setProveProgress((p) => ({
        stage: p?.stage ?? 'execute',
        phase: 'error',
        error: (e as Error)?.message ?? String(e),
        times: p?.times,
      }));
    }
  };

  // "Continue when ready": this is where the composite credit score is REGISTERED with the credit
  // agency — register(id) seeds the subject's strike accumulator to the point at infinity — and the
  // score is recorded. With a bank proof the order is: reputation attestation (in-circuit recursive
  // UltraHonk verify + tier membership) FIRST, then register, then record_attested_score, which has
  // the agency verify (cross-contract agency -> reputation call) that the attestation note exists
  // before inserting the score; runProving runs ops sequentially so the attestation has settled by
  // the time record_attested_score reads it. Without a bank proof, register + plain record_score
  // run instead. Either way exactly one score-recording op records the same composite score, so
  // O4's open_credit_line sum check is unaffected. The next screen (O4) opens the credit line,
  // which reads this now-settled state. On success the ProvingModal close advances to the result.
  const handleContinue = async () => {
    const borrower = accounts.borrower;
    const id = borrower.address;
    const registerCall = creditAgency.methods.register(id);
    const ops = [];

    // If a bank proof was generated, submit it to reputation.new_attestation FIRST, then register,
    // then record the score via record_attested_score (the agency checks the now-settled
    // attestation note exists; registration only seeds the strike accumulator, which nothing reads
    // until O4's open_credit_line, so it can follow the attestation). (No extra block mining
    // needed: the deploy flow already advanced past the tier-root delay.)
    const rec = bankProof ? await loadBankAttestation() : null;
    const tier = rec ? tierTree.tiers.find((t) => t.threshold === rec.tier) : undefined;
    if (bankProof && rec && tier) {
      const attCall = reputation.methods.new_attestation(
        Fr.fromHexString(rec.publicInputs[0]), // secret_reputation_id == public_inputs[0]
        tierTree.sourceId, //                     reputation_source_id (u16)
        rec.vkFields.map(Fr.fromHexString), //    vk (115 fields)
        rec.proofFields.map(Fr.fromHexString), // proof (500 fields)
        rec.publicInputs.map(Fr.fromHexString), // public_inputs ([Field; 3])
        Fr.fromHexString(tier.vkHash), //         key_hash
        new Fr(BigInt(tier.leafIndex)), //        leaf_index
        tier.siblingPath.map(Fr.fromHexString), // sibling_path ([Field; 8])
      );
      ops.push({
        label: 'Credit score · verify attestation',
        visibility: 'private' as const,
        profile: () => fpcProfile(attCall, borrower.address, SUBMIT_PROFILE_OPTS),
        send: () => fpcSend(attCall, borrower.address),
      });
    }

    ops.push({
      label: 'Register with credit agency',
      visibility: 'private' as const, // seeds the public strike accumulator to the point at infinity
      profile: () => fpcProfile(registerCall, borrower.address, SUBMIT_PROFILE_OPTS),
      send: () => fpcSend(registerCall, borrower.address),
    });

    if (bankProof && rec && tier) {
      const recordAttestedCall = creditAgency.methods.record_attested_score(
        id,
        tierTree.sourceId,
        BigInt(score),
      );
      ops.push({
        label: 'Record credit score (attested)',
        visibility: 'private' as const, // agency -> reputation cross-contract attestation check + note insert
        profile: () => fpcProfile(recordAttestedCall, borrower.address, SUBMIT_PROFILE_OPTS),
        send: () => fpcSend(recordAttestedCall, borrower.address),
      });
    } else {
      const recordCall = creditAgency.methods.record_score(id, CREDIT_SCORE_SOURCE_ID, BigInt(score));
      ops.push({
        label: 'Record credit score',
        visibility: 'private' as const, // inserts the private CreditScoreNote
        profile: () => fpcProfile(recordCall, borrower.address, SUBMIT_PROFILE_OPTS),
        send: () => fpcSend(recordCall, borrower.address),
      });
    }

    // On-chain Morpho loan: if accepted (via the info modal), prove it here — ONE storage_proof tx
    // where the contract verifies the storage path privately (recursive, via the precomputed capsules)
    // and enqueues the public account_proof.
    if (loanAccepted) {
      const { ethAddress, slotKey, slotContents, root } = loadStorageProofArgs();
      const capsules = buildStorageProofCapsules(storageProof.address);
      const loanCall = storageProof.methods
        .storage_proof(ethAddress, slotKey, slotContents, root)
        .with({ capsules });
      ops.push({
        label: 'Loan position · storage + account proof',
        visibility: 'private' as const, // private storage path + enqueued public account_proof
        profile: () => fpcProfile(loanCall, borrower.address, SUBMIT_PROFILE_OPTS),
        send: () => fpcSend(loanCall, borrower.address),
      });
    }

    submittingRef.current = true;
    try {
      await runProving('Finalising your credit score', ops);
    } catch {
      // surfaced in the modal; stay on the page (only nav on 'done')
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
  const done = rows.filter((r) =>
    r.key === 'bank'
      ? bankProof !== null
      : r.key === 'identity'
        ? personhoodVerified
        : r.key === 'onchain'
          ? loanAccepted
          : r.status === 'ready',
  ).length;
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
            const isIdentity = r.key === 'identity';
            const isOnchain = r.key === 'onchain';
            const bankConnected = isBank && bankSessionId !== null;
            const highlight = isBank
              ? bankProof !== null
              : isIdentity
                ? personhoodVerified
                : isOnchain
                  ? loanAccepted
                  : r.status === 'ready';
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
                  ) : isIdentity ? (
                    personhoodVerified ? 'personhood verified' : 'scan your passport'
                  ) : isOnchain ? (
                    loanAccepted ? 'loan accepted · proven on submit' : 'prove your Morpho loan'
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
                        onClick={onGenerateProof}
                        disabled={!bankWitness || capturing}
                        style={{
                          padding: '6px 12px',
                          fontSize: 11,
                          whiteSpace: 'nowrap',
                          opacity: bankWitness && !capturing ? 1 : 0.5,
                        }}
                      >
                        {capturing ? 'Capturing…' : 'Generate proof'}
                      </GhostBtn>
                    )
                  ) : isIdentity ? (
                    personhoodVerified ? (
                      readyBadge
                    ) : (
                      <GhostBtn
                        onClick={() => setShowZk(true)}
                        style={{ padding: '6px 12px', fontSize: 11, whiteSpace: 'nowrap' }}
                      >
                        Connect ZKPassport
                      </GhostBtn>
                    )
                  ) : isOnchain ? (
                    loanAccepted ? (
                      readyBadge
                    ) : (
                      <GhostBtn
                        onClick={() => setLoanInfoOpen(true)}
                        style={{ padding: '6px 12px', fontSize: 11, whiteSpace: 'nowrap' }}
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
          {nameError && (
            <div
              style={{
                marginTop: 12,
                border: `1px solid ${T.alert}`,
                padding: '10px 14px',
                fontFamily: F.mono,
                fontSize: 11,
                color: T.alert,
                letterSpacing: '0.02em',
              }}
            >
              ✕ {nameError}
            </div>
          )}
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
        status={`Quote so far $18,400 · ${UNRUGD_RATE}% APR · raises as more proofs land`}
        primary="Continue when ready"
        onPrimary={handleContinue}
        onSecondary={() => nav('/apply/sources')}
      />
      {/* The "what we'll prove" review. On "Prove" it closes and the in-app ProvingModal runs the
          proof IN-PAGE (threaded — the whole app is cross-origin-isolated; no popup window). */}
      <BankProofInfoModal
        open={infoOpen}
        witness={bankWitness}
        display={capturedDisplay}
        onClose={() => setInfoOpen(false)}
        onProve={() => {
          setInfoOpen(false);
          generateBankProof();
        }}
      />
      {/* Morpho loan "what we'll prove" — shows the storage leaf + proof chain; Prove sends the storage_proof tx. */}
      <StorageProofInfoModal
        open={loanInfoOpen}
        onClose={() => setLoanInfoOpen(false)}
        onAccept={() => {
          setLoanInfoOpen(false);
          setLoanAccepted(true);
        }}
      />
      <ProvingModal {...proving} onClose={onProvingClose} />
      <ZkPassportModal
        open={showZk}
        onClose={() => setShowZk(false)}
        expectedName={capturedDisplay?.name}
        onVerified={(name) => {
          setPersonhoodName(name);
          setPersonhoodVerified(true);
          setNameError(null);
          setShowZk(false);
        }}
      />
      {/* In-page zktls credit proof: a spinner tracking the real witgen/proving/verifying stages. */}
      <ProveSpinner
        open={proveProgress !== null}
        title={
          bankWitness
            ? `Bank credit · limit ≥ $${Number(bankWitness.min_credit_limit).toLocaleString()}`
            : 'Bank credit proof'
        }
        stage={proveProgress?.stage ?? 'encode'}
        phase={proveProgress?.phase ?? 'proving'}
        error={proveProgress?.error}
        times={proveProgress?.times}
        onClose={() => setProveProgress(null)}
      />
    </Chrome>
  );
}
