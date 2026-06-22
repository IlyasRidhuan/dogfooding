import { useCallback, useRef, useState } from 'react';

/* Drives a proving "flow": a sequence of operations (each a real tx). For each
 * op we profile it (profileMode: 'execution-steps') to get the genuine ordered
 * circuit list — app functions AND kernel circuits (init/inner/reset/tail) —
 * then run the real send() while advancing the rows. The names/order/kernels
 * are real (from the profiler); per-row timing is paced by gate count, with the
 * final row reflecting the actual tx completion (the SDK exposes no per-circuit
 * proving event, only this profiled list + a log stream).
 */

export type ProvingStepStatus = 'pending' | 'proving' | 'done';

export interface ProvingStepView {
  name: string;
  kind: 'app' | 'kernel';
  status: ProvingStepStatus;
  gateCount?: number;
  /** Per-circuit proving time (ms): the op's real send() wall-clock apportioned
   *  by gate count. Set once the op completes (the SDK exposes no per-circuit
   *  proving event, so the split is gate-weighted but the total is real). */
  provingMs?: number;
}

export interface ProvingOperationView {
  label: string;
  steps: ProvingStepView[];
  /** Whether the app-level call is public (AVM, sequencer-side — not proven on
   *  device) or private. Public ops only prove the account entrypoint + kernels. */
  visibility?: 'public' | 'private';
  /** L2 gas consumed by the PUBLIC (AVM) portion of this op, from the tx
   *  simulation's `gasUsed.publicGas.l2Gas`. Only set for public ops; private
   *  ops have no AVM execution, so this stays undefined (rendered as N/A). */
  l2Gas?: number;
  /** DA gas for the public portion (`gasUsed.publicGas.daGas`), captured for
   *  completeness alongside l2Gas. */
  daGas?: number;
  /** Total tx gas (DA / L2) — the whole tx incl. private side effects (the fee basis), distinct from
   *  l2Gas/daGas above which are the PUBLIC (AVM) slice only. Set from the fee-payment profile. */
  txDaGas?: number;
  txL2Gas?: number;
  /** Gas cost of this op in AZT (Fee Juice) — the real, varying number. Set from the fee-payment
   *  profile; undefined when the op fell back to default Fee Juice. */
  feeAzt?: number;
  /** USDT charged for this op via the FPC at 1 AZT=$0.02 (paid in token, not Fee Juice). Undefined on
   *  fallback. NB: sandbox gas is sub-cent, so this floors at the USDT minimum ($0.0001). */
  feeUsd?: number;
}

export type ProvingPhase = 'idle' | 'simulating' | 'proving' | 'done' | 'error';

export interface ProvingState {
  open: boolean;
  title: string;
  phase: ProvingPhase;
  operations: ProvingOperationView[];
  txHashes: string[];
  error?: string;
  /** Real wall-clock time for the whole flow (ms), set when done. */
  totalMs?: number;
  /** Sum of L2 gas across all PUBLIC (AVM) ops in this flow. Undefined when no
   *  public op reported gas. */
  totalL2Gas?: number;
}

/** Structural slice of TxProfileResult — avoids a hard import. `fpcFeeUsd` is attached by fpcProfile
 *  when the op pays its fee in USDT via the FPC. */
interface ProfileLike {
  executionSteps: { functionName: string; gateCount?: number }[];
  fpcGasDa?: number;
  fpcGasL2?: number;
  fpcFeeAzt?: number;
  fpcFeeUsd?: number;
}

/** Structural slice of aztec.js `SimulationResult` (with `includeMetadata`):
 *  `gasUsed.publicGas` is the AVM-only gas (l2Gas / daGas). Avoids a hard
 *  import on @aztec/aztec.js so the hook stays decoupled. */
export interface GasEstimateLike {
  gasUsed?: { publicGas?: { l2Gas?: number; daGas?: number } };
}

export interface ProvingOpInput {
  label: string;
  /** Public app-level call (no client-side proof of the call itself). */
  visibility?: 'public' | 'private';
  /** Profile the tx to enumerate its circuits (best-effort). */
  profile: () => Promise<ProfileLike>;
  /** Estimate the public (AVM) L2/DA gas for this op via a metadata-included
   *  simulation. Only meaningful for public ops; omit for private ones. */
  estimateGas?: () => Promise<GasEstimateLike>;
  /** Actually prove + send the tx. */
  send: () => Promise<unknown>;
}

const INITIAL: ProvingState = {
  open: false,
  title: '',
  phase: 'idle',
  operations: [],
  txHashes: [],
};

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const isKernel = (name: string) => /kernel/i.test(name);
const stepMs = (gates?: number) => Math.min(1800, Math.max(250, Math.round((gates ?? 600_000) / 3000)));

function extractHash(res: unknown): string | undefined {
  const r = res as { txHash?: { toString(): string }; receipt?: { txHash?: { toString(): string } } };
  return r?.txHash?.toString?.() ?? r?.receipt?.txHash?.toString?.();
}

/** Await the MINED receipt if send() returned a SentTx-like handle. send() can resolve before the tx
 *  is included in a block, so without this 'done' fires while reads still see pre-tx state. */
async function awaitMined(res: unknown): Promise<unknown> {
  const r = res as { wait?: () => Promise<unknown> };
  if (typeof r?.wait === 'function') {
    try {
      return await r.wait();
    } catch {
      /* wait() not supported in this shape — fall through to the raw result */
    }
  }
  return res;
}

export function useProvingFlow() {
  const [state, setState] = useState<ProvingState>(INITIAL);
  const hashes = useRef<string[]>([]);

  const close = useCallback(() => setState(INITIAL), []);

  const setStepStatus = useCallback((opIdx: number, stepIdx: number, status: ProvingStepStatus) => {
    setState((prev) => {
      const operations = prev.operations.map((op, i) => {
        if (i !== opIdx) return op;
        const steps = op.steps.map((s, j) => (j === stepIdx ? { ...s, status } : s));
        return { ...op, steps };
      });
      return { ...prev, operations };
    });
  }, []);

  const run = useCallback(
    async (title: string, ops: ProvingOpInput[]) => {
      hashes.current = [];
      const startedAt = performance.now();
      setState({
        open: true,
        title,
        phase: 'simulating',
        operations: ops.map((o) => ({ label: o.label, visibility: o.visibility, steps: [] })),
        txHashes: [],
      });

      try {
        for (let i = 0; i < ops.length; i++) {
          // 1) Profile to get the real circuit list (falls back to one row).
          setState((s) => ({ ...s, phase: 'simulating' }));
          let steps: ProvingStepView[];
          let feeUsd: number | undefined;
          let feeAzt: number | undefined;
          let txDaGas: number | undefined;
          let txL2Gas: number | undefined;
          try {
            const prof = await ops[i].profile();
            const es = (prof as ProfileLike).executionSteps ?? [];
            feeUsd = (prof as ProfileLike).fpcFeeUsd;
            feeAzt = (prof as ProfileLike).fpcFeeAzt;
            txDaGas = (prof as ProfileLike).fpcGasDa;
            txL2Gas = (prof as ProfileLike).fpcGasL2;
            console.debug(
              `[proving] ${ops[i].label}: profiled ${es.length} steps`,
              es.map((s) => s.functionName),
            );
            steps = es.map((s) => ({
              name: s.functionName,
              kind: isKernel(s.functionName) ? 'kernel' : 'app',
              status: 'pending' as const,
              gateCount: s.gateCount,
            }));
            if (steps.length === 0) throw new Error('profile returned no executionSteps');
          } catch (e) {
            console.warn(`[proving] profile failed for ${ops[i].label} — single-row fallback:`, e);
            steps = [{ name: ops[i].label, kind: 'app', status: 'pending' }];
          }
          // 1b) For PUBLIC (AVM) ops, estimate the L2/DA gas via a
          //     metadata-included simulation. The profile result carries no
          //     gas, so this is a separate call. Best-effort: a failure here
          //     must not block proving.
          let l2Gas: number | undefined;
          let daGas: number | undefined;
          if (ops[i].visibility === 'public' && ops[i].estimateGas) {
            try {
              const est = await ops[i].estimateGas!();
              l2Gas = est?.gasUsed?.publicGas?.l2Gas;
              daGas = est?.gasUsed?.publicGas?.daGas;
            } catch {
              // Leave gas undefined; the modal renders it as N/A.
            }
          }

          setState((s) => {
            const operations = [...s.operations];
            operations[i] = { ...operations[i], steps, l2Gas, daGas, feeUsd, feeAzt, txDaGas, txL2Gas };
            const totalL2Gas = operations.reduce<number | undefined>(
              (acc, op) => (op.l2Gas == null ? acc : (acc ?? 0) + op.l2Gas),
              undefined,
            );
            return { ...s, operations, totalL2Gas, phase: 'proving' };
          });

          // 2) Prove + send. Animate all-but-last on a gate-weighted timer
          //    racing the real tx; the last row reflects real completion.
          const sendP = ops[i].send();
          const opStart = performance.now();
          let settled = false;
          sendP.then(
            () => (settled = true),
            () => (settled = true),
          );

          for (let s = 0; s < steps.length - 1; s++) {
            setStepStatus(i, s, 'proving');
            await sleep(settled ? 120 : stepMs(steps[s].gateCount));
            setStepStatus(i, s, 'done');
          }

          const last = steps.length - 1;
          setStepStatus(i, last, 'proving');
          const sent = await sendP; // throws on revert -> error phase, row stays 'proving'
          const res = await awaitMined(sent); // block until mined so 'done' means post-state is live
          setStepStatus(i, last, 'done');

          // Apportion the op's real proving wall-clock across its circuits by gates.
          const opMs = performance.now() - opStart;
          setState((prev) => {
            const operations = prev.operations.map((op, idx) => {
              if (idx !== i) return op;
              const weights = op.steps.map((s) => s.gateCount ?? 1);
              const total = weights.reduce((a, b) => a + b, 0) || 1;
              const stepsTimed = op.steps.map((s, k) => ({
                ...s,
                provingMs: Math.round((opMs * weights[k]) / total),
              }));
              return { ...op, steps: stepsTimed };
            });
            return { ...prev, operations };
          });

          const h = extractHash(res) ?? extractHash(sent);
          if (h) hashes.current.push(h);
          setState((s) => ({ ...s, txHashes: [...hashes.current] }));
        }

        setState((s) => ({ ...s, phase: 'done', totalMs: performance.now() - startedAt }));
      } catch (e) {
        setState((s) => ({ ...s, phase: 'error', error: (e as Error)?.message ?? String(e) }));
        throw e;
      }
    },
    [setStepStatus],
  );

  return { state, run, close };
}
