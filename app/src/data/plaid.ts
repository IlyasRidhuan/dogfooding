/* Browser-side client for the backend. The backend fronts Plaid (it holds the
 * client_id/secret) and tunnels the capture through the independent key-blind relay.
 *
 * Connect uses Plaid HOSTED LINK: the backend mints a Hosted Link session and returns a
 * hosted_link_url (opened in a popup/tab — Plaid hosts the Link UI, so NO cross-origin iframe is
 * embedded in our page and the whole app can be cross-origin-isolated) plus the link_token. The
 * browser then POLLS /api/plaid/hosted-status with that link_token until Plaid reports the session
 * complete; the backend exchanges the public_token server-side and returns a sessionId. The
 * access_token / public_token never reach the browser. */

const BACKEND_URL = import.meta.env.VITE_BACKEND_URL ?? 'http://localhost:8789';

async function post<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${BACKEND_URL}${path}`, {
    method: 'POST',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json();
  if (!res.ok) throw new Error((json as { error?: string }).error ?? `${path} failed (${res.status})`);
  return json as T;
}

/** Create a Hosted Link session: returns the Plaid-hosted URL to open + the link_token to poll with. */
export async function createHostedLink(): Promise<{ hostedLinkUrl: string; linkToken: string }> {
  const { hosted_link_url, link_token } = await post<{ hosted_link_url: string; link_token: string }>(
    '/api/plaid/link-token',
  );
  return { hostedLinkUrl: hosted_link_url, linkToken: link_token };
}

/** Outcome of one Hosted Link status poll. */
export type HostedStatus =
  | { status: 'pending' }
  | { status: 'complete'; sessionId: string }
  | { status: 'error'; error: unknown };

/** Poll the status of a Hosted Link session. On 'complete' the backend has already exchanged the
 *  public_token server-side and returns the sessionId. */
export async function pollHostedStatus(linkToken: string): Promise<HostedStatus> {
  return post<HostedStatus>('/api/plaid/hosted-status', { link_token: linkToken });
}

/** The circuit witness + display metadata used to prove a credit tier. */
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
