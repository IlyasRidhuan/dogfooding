/* Browser-side client for the broker (app backend). The broker fronts Plaid (it holds the
 * client_id/secret) and the independent attestor. The browser only ever handles ephemeral,
 * low-privilege tokens: the link_token (to open Link) and the public_token (handed straight
 * back for exchange). The access_token never reaches the browser — the broker returns a
 * sessionId instead. */

const BROKER_URL = import.meta.env.VITE_BROKER_URL ?? 'http://localhost:8789';

async function post<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${BROKER_URL}${path}`, {
    method: 'POST',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json();
  if (!res.ok) throw new Error((json as { error?: string }).error ?? `${path} failed (${res.status})`);
  return json as T;
}

/** Create a link_token for opening Plaid Link. */
export async function createLinkToken(): Promise<string> {
  const { link_token } = await post<{ link_token: string }>('/api/plaid/link-token');
  return link_token;
}

/** Swap the public_token (from Link) for a server-side session handle. */
export async function exchangePublicToken(publicToken: string): Promise<string> {
  const { sessionId } = await post<{ sessionId: string }>('/api/plaid/exchange', {
    public_token: publicToken,
  });
  return sessionId;
}

/** The circuit witness + display metadata the attestor returns (mirrors attest.ts TierWitness). */
export interface TierWitness {
  tier: number;
  limit: number;
  ownerName: string;
  account: { id: string; name: string };
  url: string;
  cert: { cn?: string; issuer?: string; validTo?: string };
  owner_id: string;
  min_credit_limit: string;
  hash: number[];
  signature: number[];
  data_hashes: number[][];
  contents: { len: number; storage: number[] }[];
  request_urls: { len: number; storage: number[] }[];
}

/** Run the attestation for a connected session (real TLS /identity -> signed witness). */
export async function attest(sessionId: string): Promise<TierWitness> {
  return post<TierWitness>('/api/plaid/attest', { sessionId });
}
