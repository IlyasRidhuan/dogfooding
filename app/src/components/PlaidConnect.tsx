import { useEffect, useRef, useState } from 'react';
import { usePlaidLink } from 'react-plaid-link';
import { T, F } from '@/tokens';
import { GhostBtn } from './GhostBtn';
import { createLinkToken, exchangePublicToken } from '@/data/plaid';

const btn = { padding: '6px 12px', fontSize: 11 } as const;

/* The [Connect] button on O3's Bank Link row. Fetches a link_token from the broker, opens
 * Plaid Link, and on success exchanges the public_token for a broker session handle. */
export function PlaidConnectButton({ onConnected }: { onConnected: (sessionId: string) => void }) {
  const [token, setToken] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const fetched = useRef(false);

  useEffect(() => {
    // StrictMode invokes mount effects twice in dev; guard so we fetch exactly one link_token
    // (two tokens would make usePlaidLink re-embed link-initialize.js).
    if (fetched.current) return;
    fetched.current = true;
    createLinkToken().then(setToken).catch((e) => setErr((e as Error).message));
  }, []);

  if (err) {
    return (
      <span title={err} style={{ fontFamily: F.mono, fontSize: 10, color: T.accent, letterSpacing: '0.06em' }}>
        connect failed
      </span>
    );
  }
  // Mount the Plaid hook only once we have a stable token, so the Link script embeds once.
  if (!token) {
    return (
      <GhostBtn disabled style={{ ...btn, opacity: 0.5 }}>
        Connect
      </GhostBtn>
    );
  }
  return <PlaidLinkInner token={token} onConnected={onConnected} onError={setErr} />;
}

function PlaidLinkInner({
  token,
  onConnected,
  onError,
}: {
  token: string;
  onConnected: (sessionId: string) => void;
  onError: (msg: string) => void;
}) {
  const { open, ready } = usePlaidLink({
    token,
    onSuccess: (publicToken) => {
      exchangePublicToken(publicToken)
        .then(onConnected)
        .catch((e) => onError((e as Error).message));
    },
  });

  return (
    <GhostBtn disabled={!ready} onClick={() => open()} style={{ ...btn, opacity: ready ? 1 : 0.5 }}>
      Connect
    </GhostBtn>
  );
}
