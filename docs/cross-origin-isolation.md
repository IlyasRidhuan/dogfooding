# Cross-origin isolation (site-wide) for in-page threaded proving

**App:** UNRUGD zkTLS lending app (`/app`, Vite + React + `@aztec/bb.js`)

The whole app document is served **cross-origin isolated** (`COOP` + `COEP`) so that bb.js can use
`SharedArrayBuffer` and spin up worker threads. The expensive work — proving the
`zktls_credit_attestation` circuit (~1.03M gates) in the browser — then runs **in-page,
multi-threaded**, with no popup and no separate prover document. This is possible because the app
embeds **no cross-origin iframe**: fonts and all assets are same-origin, and the bank connection
uses Plaid **Hosted Link** (Plaid's own hosted URL opened in a popup) rather than an embedded
cross-origin Plaid iframe.

---

## 1. Why isolation is needed

bb.js proves much faster when it can run multi-threaded wasm. Multi-threading needs
`SharedArrayBuffer`, and the browser only exposes `SharedArrayBuffer` to a document that is
**cross-origin isolated** (`self.crossOriginIsolated === true`). A document becomes cross-origin
isolated only when it ships **both**:

- `Cross-Origin-Opener-Policy: same-origin`
- `Cross-Origin-Embedder-Policy: require-corp` (or `credentialless`)

on its own HTTP response. With isolation off, `crossOriginIsolated` is `false`, `SharedArrayBuffer`
is unavailable, and bb.js falls back to a single thread — correct, just slower.

`COEP: require-corp` has a cost: every **cross-origin subresource** the document loads must carry a
`Cross-Origin-Resource-Policy` header, and every **embedded cross-origin iframe** must itself send
COEP. A third party that does neither (e.g. a CDN that sets no CORP/COEP) fails to load once COEP is
on. Historically this is exactly what blocks COEP: an embedded Plaid Link iframe from
`cdn.plaid.com` carries no CORP/COEP, so `require-corp` would break it.

## 2. Why the app *can* be isolated everywhere

This app sidesteps the conflict structurally — it embeds **no cross-origin resource**:

- **Same-origin assets.** Fonts, JS modules, and the bb.js / acvm / abi wasm are all served
  same-origin by Vite. Same-origin subresources are exempt from CORP enforcement (and we also tag
  our own responses with `Cross-Origin-Resource-Policy: same-origin`, see §3).
- **Plaid via Hosted Link, not an iframe.** The bank-connect flow uses Plaid **Hosted Link**: the
  backend mints a Hosted Link session and the browser opens Plaid's own `hosted_link_url` in a
  **popup/tab**. Plaid hosts the entire Link UI on its own origin; nothing from `cdn.plaid.com` is
  embedded in our document. Because there is no cross-origin iframe and no cross-origin subresource,
  there is nothing for `COEP: require-corp` to break — so the **whole top-level document** can be
  isolated.

bb.js's thread workers are same-origin **dedicated workers** of the isolated document. A dedicated
worker does not negotiate its own COOP/COEP; it inherits the creating document's cross-origin
isolation. Since the parent document is isolated, the workers get `self.crossOriginIsolated === true`
and can map the shared wasm memory — no extra configuration.

## 3. The exact headers

`app/vite.config.ts` defines `crossOriginIsolatePlugin()`, which sets **the same three headers on
every response**, in both `vite dev` (`configureServer`) and `vite preview`
(`configurePreviewServer`):

```
Cross-Origin-Opener-Policy:   same-origin
Cross-Origin-Embedder-Policy: require-corp
Cross-Origin-Resource-Policy: same-origin
```

- `COOP: same-origin` + `COEP: require-corp` are the pair that makes the document cross-origin
  isolated.
- `CORP: same-origin` marks our own same-origin responses so that, under `require-corp`, the app's
  modules / assets / fonts load.

There is **no per-route carve-out**: the headers apply site-wide. (`credentialless` is noted in the
config as the fallback COEP value if some future cross-origin subresource ever needs to load without
a CORP header; it is not used today.)

## 4. The connect flow (Plaid Hosted Link)

Files: `app/src/components/PlaidConnect.tsx` (UI + polling), `app/src/data/plaid.ts` (browser
client), `app/server/backend.ts` (Plaid-facing backend). The browser never sees the
`public_token` or `access_token` — only a `sessionId`.

1. **Create.** On the `[Connect]` click, the button **synchronously** opens an `about:blank` popup
   (preserving the user gesture so it isn't popup-blocked), then calls the backend
   `POST /api/plaid/link-token`. The backend calls Plaid `/link/token/create` with `hosted_link: {}`,
   which makes Plaid host the Link UI at its own URL, and returns `{ hosted_link_url, link_token }`.
   The browser navigates the popup to `hosted_link_url`.
2. **Poll.** The browser polls `POST /api/plaid/hosted-status` (every 2 s) with the `link_token`.
   The backend calls Plaid `/link/token/get` and inspects the `link_sessions` array for a completed
   session. Completion is detected by **polling**, not by the popup closing — Plaid records the
   completed session server-side and it is eventually-consistent, so polling continues for a grace
   window (`POST_CLOSE_GRACE_MS`, 30 s) after the popup closes before concluding a cancel, with an
   overall timeout (`OVERALL_TIMEOUT_MS`, 300 s).
3. **Exchange.** When `/link/token/get` reports a completed session with a `public_token`, the
   **backend** exchanges it via Plaid `/item/public_token/exchange` for an `access_token`, stores it
   under a freshly minted `sessionId`, and returns `{ status: 'complete', sessionId }`.
4. **sessionId.** The browser receives only the `sessionId` and calls `onConnected(sessionId)`. The
   `sessionId` is later used for `/api/plaid/capture` (the authenticated `/identity/get` call
   tunnelled through the key-blind relay).

Because Hosted Link runs entirely in a popup on Plaid's origin, the isolated main document never
embeds Plaid and stays cross-origin isolated throughout.

## 5. In-page threaded proving

File: `app/src/data/proveCiphertext.ts`. Proving runs **entirely in the main document** — there is
no popup or separate prover document for the proof itself.

```js
const threads = self.crossOriginIsolated ? navigator.hardwareConcurrency || 4 : 1;
const api = await Barretenberg.new({ threads });
```

Because the document is isolated app-wide, `self.crossOriginIsolated === true`, so bb.js threads up
to `navigator.hardwareConcurrency` workers backed by shared wasm memory. The
`zktls_credit_attestation` build is 1,031,895 gates — under 2^20 (1,048,576) — so it rounds up to a
2^20 subgroup and bb.js's **default CRS** (`getDefaultSrsSize()` = 2^20 in the browser) is exactly
large enough; no `initSRSChonk` call is needed. If the circuit ever exceeded 2^20 again, the prover
would need a larger CRS.

If a deploy can't set isolation headers, `crossOriginIsolated` is `false`, `threads` falls back to
`1`, and proving still works single-threaded.

## 6. Production header requirement

`vite build` emits **static files only — it does not emit headers**. The plugin above runs only
under `vite dev` / `vite preview`. In production you **must** set the same three headers **site-wide
(every path)** at your static host / CDN so the whole app is cross-origin isolated and bb.js threads
in-page:

```
Cross-Origin-Opener-Policy:   same-origin
Cross-Origin-Embedder-Policy: require-corp
Cross-Origin-Resource-Policy: same-origin
```

This is safe site-wide precisely because Plaid Hosted Link opens Plaid's own URL in a popup rather
than embedding a cross-origin iframe — there are no cross-origin embeds to break under COEP. (If a
future cross-origin subresource must load without CORP, switch COEP to `credentialless`.)

Examples (per the caveat block in `vite.config.ts`):

- **Netlify** `_headers`: a `/*` block with the three headers above.
- **Vercel** `vercel.json`: a `headers` rule with `source: "/(.*)"`.
- **nginx**: `add_header` for the three headers in the `server` / `location` block.

If the host cannot set isolation headers at all, the app still works — `proveCiphertext.ts` detects
`crossOriginIsolated === false` and proves single-threaded (correct, just slower).

---

### Sources

- web.dev — *Making your website "cross-origin isolated" using COOP and COEP*: https://web.dev/articles/coop-coep
- web.dev — *A guide to enable cross-origin isolation*: https://web.dev/articles/cross-origin-isolation-guide
- MDN — *Cross-Origin-Embedder-Policy*: https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Cross-Origin-Embedder-Policy
- MDN — *Cross-Origin-Opener-Policy*: https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Cross-Origin-Opener-Policy
- MDN — *Window.crossOriginIsolated*: https://developer.mozilla.org/en-US/docs/Web/API/Window/crossOriginIsolated
- Plaid Docs — *Hosted Link*: https://plaid.com/docs/link/hosted-link/
- Barretenberg `ts/README` — threads default to #cores; COOP/COEP ⇒ multi-threaded wasm: https://github.com/AztecProtocol/barretenberg/tree/master/ts
