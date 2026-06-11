import { useEffect, useRef, useState } from 'react';
import { T, F } from '@/tokens';
import { GhostBtn } from './GhostBtn';
import { createHostedLink, pollHostedStatus, type HostedStatus } from '@/data/plaid';

const btn = { padding: '6px 12px', fontSize: 11 } as const;

const POLL_MS = 2000;
// Keep polling this long AFTER the popup closes: Plaid records the completed Hosted Link session
// server-side and it's eventually-consistent, so the user closing the success page races ahead of
// link_sessions appearing in /link/token/get. Only conclude "cancelled" if still pending past this.
const POST_CLOSE_GRACE_MS = 30_000;
// Hard stop so a never-finished session doesn't poll forever.
const OVERALL_TIMEOUT_MS = 300_000;
// Polling spans minutes, so a single failed poll (backend restart, Plaid 502, network blip) must NOT
// abort an otherwise-fine session. Tolerate transient errors and only surface a failure after this
// many CONSECUTIVE failed polls (~12s); any successful poll resets the counter.
const MAX_CONSECUTIVE_ERRORS = 6;

const errMsg = (e: unknown): string =>
  (e as { error_message?: string; error_code?: string } | null)?.error_message ??
  (e as { error_code?: string } | null)?.error_code ??
  'Plaid Link exited';

/* The [Connect] button on O3's Bank Link row — Plaid HOSTED LINK (no embedded cross-origin iframe, so
 * the app stays cross-origin-isolated for threaded proving). On click: fetch { hosted_link_url,
 * link_token }, open the hosted bank-picker in a popup, and POLL the backend until Plaid reports the
 * session complete (backend exchanges the public_token server-side → sessionId) → onConnected.
 *
 * Completion is detected by POLLING /link/token/get, NOT by the popup closing — the popup is closed by
 * the user (or itself) right after they finish, and the completed session shows up in link_sessions a
 * moment later. So we poll continuously and keep going for POST_CLOSE_GRACE_MS after the popup closes;
 * only if it's still pending past that do we treat it as a cancel. */
export function PlaidConnectButton({ onConnected }: { onConnected: (sessionId: string) => void }) {
  const [err, setErr] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);

  const st = useRef({
    poll: null as ReturnType<typeof setTimeout> | null,
    popup: null as Window | null,
    done: false,
    startedAt: 0,
    closedAt: 0,
    errs: 0,
    lastErr: '' as string,
  });

  // On unmount: stop the loop, ignore any in-flight poll resolution (so it can't setState/onConnected
  // after unmount), and close the popup.
  useEffect(
    () => () => {
      const s = st.current;
      s.done = true;
      if (s.poll) clearTimeout(s.poll);
      try { s.popup?.close(); } catch { /* ignore */ }
    },
    [],
  );

  const onClick = async () => {
    if (connecting) return;
    const s = st.current;
    s.done = false;
    s.closedAt = 0;
    s.startedAt = Date.now();
    s.errs = 0;
    s.lastErr = '';
    setErr(null);
    setConnecting(true);

    // Open synchronously (preserve the user gesture so it isn't popup-blocked); navigate once we have URL.
    const popup = window.open('about:blank', 'unrugd-plaid', 'width=480,height=760');
    s.popup = popup;
    if (!popup) {
      setErr('popup blocked — allow popups and retry');
      setConnecting(false);
      return;
    }

    let linkToken: string;
    try {
      const { hostedLinkUrl, linkToken: lt } = await createHostedLink();
      linkToken = lt;
      popup.location.href = hostedLinkUrl;
    } catch (e) {
      try { popup.close(); } catch { /* ignore */ }
      setErr((e as Error).message);
      setConnecting(false);
      return;
    }

    const finish = (fn: () => void) => {
      if (s.done) return;
      s.done = true;
      if (s.poll) clearTimeout(s.poll);
      try { s.popup?.close(); } catch { /* ignore */ }
      setConnecting(false);
      fn();
    };

    const settle = (r: HostedStatus): boolean => {
      if (r.status === 'complete') { finish(() => onConnected(r.sessionId)); return true; }
      if (r.status === 'error') { finish(() => setErr(errMsg(r.error))); return true; }
      return false;
    };

    const tick = async () => {
      if (s.done) return;
      try {
        const r = await pollHostedStatus(linkToken);
        if (s.done) return;
        s.errs = 0; // a good poll clears the transient-error streak
        if (settle(r)) return;
      } catch (e) {
        if (s.done) return;
        // Transient failure: tolerate a few in a row before giving up, so a backend restart / Plaid
        // hiccup mid-login doesn't abort a session that's otherwise completing.
        s.errs += 1;
        s.lastErr = (e as Error).message;
        if (s.errs >= MAX_CONSECUTIVE_ERRORS) {
          finish(() => setErr(s.lastErr || 'connect failed'));
          return;
        }
        // else fall through and reschedule another poll.
      }
      const now = Date.now();
      if (now - s.startedAt > OVERALL_TIMEOUT_MS) {
        finish(() => setErr('connect timed out'));
        return;
      }
      // Note when the popup closed; keep polling through the grace window to catch the (eventually
      // consistent) completed session, then give up silently if still pending.
      if (s.popup?.closed && s.closedAt === 0) s.closedAt = now;
      if (s.closedAt !== 0 && now - s.closedAt > POST_CLOSE_GRACE_MS) {
        finish(() => { /* closed + still pending after grace → genuine cancel, silent, retryable */ });
        return;
      }
      s.poll = setTimeout(tick, POLL_MS);
    };

    s.poll = setTimeout(tick, POLL_MS);
  };

  if (err) {
    return (
      <span
        title={err}
        onClick={() => setErr(null)}
        style={{ fontFamily: F.mono, fontSize: 10, color: T.accent, letterSpacing: '0.06em', cursor: 'pointer' }}
      >
        connect failed · retry
      </span>
    );
  }

  return (
    <GhostBtn disabled={connecting} onClick={onClick} style={{ ...btn, opacity: connecting ? 0.5 : 1 }}>
      {connecting ? 'Connecting…' : 'Connect'}
    </GhostBtn>
  );
}
