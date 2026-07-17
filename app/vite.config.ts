import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { nodePolyfills, type PolyfillOptions } from 'vite-plugin-node-polyfills';
import path from 'node:path';
import fs from 'node:fs';

// The local v5 @aztec packages dynamically import contract-artifact JSON via native JSON-module
// imports (`import(url, { with: { type: 'json' } })`). Vite's dev server transforms `.json` into a
// JS module served as text/javascript, which the browser rejects for a `type: 'json'` import
// ("Expected a JSON module script ... MIME type text/javascript"). This pre-middleware serves those
// artifact JSONs (which live under the aztec-packages-private checkout, addressed via /@fs/) as raw
// application/json so the native import succeeds. Scoped to that checkout so app-local JSON imports
// (static, already handled by Vite) are untouched. Dev-only.
const serveAztecArtifactJson = (repoRoot: string): Plugin => ({
  name: 'aztec-artifact-json-mime',
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      const url = req.url ?? '';
      // Only override when the browser actually performed a JSON-MODULE import (`with {type:'json'}`):
      // those requests carry `Accept: application/json`. Regular JS-module imports of a `.json` (which
      // Vite transforms to JS) send `Accept: */*` and must fall through to Vite, or they'd fail the
      // opposite MIME check ("expected JS module, got application/json").
      const wantsJson = (req.headers.accept ?? '').includes('application/json');
      if (wantsJson && url.startsWith('/@fs/') && /\.json(\?|$)/.test(url)) {
        const abs = decodeURIComponent(url.slice('/@fs'.length).split('?')[0]);
        if (abs.startsWith(repoRoot)) {
          try {
            const data = fs.readFileSync(abs);
            res.setHeader('Content-Type', 'application/json');
            res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
            res.end(data);
            return;
          } catch {
            /* fall through to Vite */
          }
        }
      }
      next();
    });
  },
});

// Cross-origin isolation for the WHOLE app.
//
// bb.js needs SharedArrayBuffer (=> crossOriginIsolated, i.e. COOP same-origin + COEP) to spin up
// worker threads for faster proving. Bank connection uses Plaid Hosted Link, which opens Plaid's own
// hosted URL in a separate popup/tab rather than embedding a cross-origin iframe, so there are no
// cross-origin embeds — fonts and all assets are same-origin — and the entire top-level document can
// be cross-origin-isolated. That lets proving run IN-PAGE, multi-threaded, with no popup window.
//
// This plugin sets COOP+COEP on every response in `vite dev` and `vite preview`. We use COEP
// `credentialless` (NOT `require-corp`): the ZKPassport SDK loads cross-origin subresources (its
// hosted circuit VKs, logo, bridge assets) that don't carry CORP, which `require-corp` would block.
// `credentialless` still yields crossOriginIsolated (so bb.js threads run in-page) but lets
// cross-origin no-CORP resources load WITHOUT credentials — the documented escape hatch. For a
// static production deploy, set the same headers SITE-WIDE at the CDN/server (see note at bottom).
const crossOriginIsolatePlugin = (): Plugin => {
  const apply = (_req: { url?: string }, res: { setHeader(k: string, v: string): void }, next: () => void) => {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    // credentialless (not require-corp) so ZKPassport's cross-origin resources load while still
    // keeping crossOriginIsolated for bb.js SharedArrayBuffer threads.
    res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
    // Still mark our own same-origin responses with CORP so the app's modules/assets/fonts load.
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    next();
  };
  return {
    name: 'cross-origin-isolate-app',
    configureServer(server) {
      server.middlewares.use(apply);
    },
    configurePreviewServer(server) {
      server.middlewares.use(apply);
    },
  };
};

// Workaround for https://github.com/davidmyersdev/vite-plugin-node-polyfills/issues/81 —
// the buffer/global/process shims fail to resolve without this. Taken from the
// Aztec playground's vite config.
const nodePolyfillsFix = (options?: PolyfillOptions): Plugin => {
  return {
    ...nodePolyfills(options),
    resolveId(source: string) {
      const m = /^vite-plugin-node-polyfills\/shims\/(buffer|global|process)$/.exec(source);
      if (m) {
        return `./node_modules/vite-plugin-node-polyfills/shims/${m[1]}/dist/index.cjs`;
      }
    },
  } as Plugin;
};

// LOCAL AZTEC v5 LINKING
// ----------------------
// The app is pinned to local, source-built Aztec v5 packages in the aztec-packages-private
// monorepo (branch v5-next) instead of the npm 4.3.0 release. We map every @aztec subpath the
// app imports DIRECTLY to the concrete built file under that package's `dest/`, resolving each
// package's `exports` map by hand (and picking the `browser` variant where the export is
// conditional). Transitive @aztec deps (stdlib, foundation, etc.) are NOT listed here: they
// resolve automatically through the monorepo's own yarn-project/node_modules/@aztec/* symlinks
// when Vite walks up from each dest file, honouring those packages' own exports maps. bb.js and
// the noir wasm packages stay in optimizeDeps.exclude (below) so their `import.meta.url` wasm
// fetch keeps working.
const AZ = path.resolve(__dirname, '../../aztec-packages-private');
const YP = path.join(AZ, 'yarn-project');
const aztecAliases = [
  // @aztec/aztec.js/<subpath> -> aztec.js/dest/api/*.js
  { find: '@aztec/aztec.js/abi', replacement: path.join(YP, 'aztec.js/dest/api/abi.js') },
  { find: '@aztec/aztec.js/addresses', replacement: path.join(YP, 'aztec.js/dest/api/addresses.js') },
  { find: '@aztec/aztec.js/authorization', replacement: path.join(YP, 'aztec.js/dest/api/authorization.js') },
  { find: '@aztec/aztec.js/contracts', replacement: path.join(YP, 'aztec.js/dest/api/contract.js') },
  { find: '@aztec/aztec.js/events', replacement: path.join(YP, 'aztec.js/dest/api/events.js') },
  { find: '@aztec/aztec.js/fields', replacement: path.join(YP, 'aztec.js/dest/api/fields.js') },
  { find: '@aztec/aztec.js/keys', replacement: path.join(YP, 'aztec.js/dest/api/keys.js') },
  { find: '@aztec/aztec.js/node', replacement: path.join(YP, 'aztec.js/dest/api/node.js') },
  { find: '@aztec/aztec.js/wallet', replacement: path.join(YP, 'aztec.js/dest/api/wallet.js') },
  // FPC fee payment (pay tx fees in a token via the ported FPCMultiAsset — see aztec/fpc/feePayment.ts)
  { find: '@aztec/aztec.js/fee', replacement: path.join(YP, 'aztec.js/dest/api/fee.js') },
  { find: '@aztec/aztec.js/protocol', replacement: path.join(YP, 'aztec.js/dest/api/protocol.js') },
  { find: '@aztec/aztec.js/tx', replacement: path.join(YP, 'aztec.js/dest/api/tx.js') },
  { find: '@aztec/stdlib/gas', replacement: path.join(YP, 'stdlib/dest/gas/index.js') },
  // @aztec/accounts/testing
  { find: '@aztec/accounts/testing', replacement: path.join(YP, 'accounts/dest/testing/index.js') },
  // @aztec/wallets/embedded (conditional export -> browser build)
  { find: '@aztec/wallets/embedded', replacement: path.join(YP, 'wallets/dest/embedded/entrypoints/browser.js') },
  // @aztec/bb.js is a real file: dependency now (local v5, self-contained — no @aztec workspace
  // deps), so it resolves via node_modules + its exports map's `browser` condition. No alias needed;
  // it stays in optimizeDeps.exclude below so its wasm `new URL(...)` loading isn't broken.
  // Noir wasm packages: `module` field = web build (browser). Symlinked into yarn-project
  // node_modules as @aztec/noir-acvm_js / @aztec/noir-noirc_abi.
  { find: '@aztec/noir-acvm_js', replacement: path.join(AZ, 'noir/packages/acvm_js/web/acvm_js.js') },
  { find: '@aztec/noir-noirc_abi', replacement: path.join(AZ, 'noir/packages/noirc_abi/web/noirc_abi_wasm.js') },
  // ZKPassport's own bb.js (4.2.0) — the version that MATCHES ZKPassport's proofs, used to verify
  // them on-device (see data/zkpassportVerify.ts). Distinct from the app's v5 @aztec/bb.js; aliased
  // so an explicit import resolves to the SDK's nested copy. Kept in optimizeDeps.exclude (its wasm).
  { find: 'zkpassport-bb', replacement: path.resolve(__dirname, 'node_modules/@zkpassport/sdk/node_modules/@aztec/bb.js') },
];

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  return {
    plugins: [
      // Serve the local v5 @aztec artifact JSONs as application/json (native JSON-module imports).
      serveAztecArtifactJson(AZ),
      react(),
      // Aztec SDK assumes Node builtins (pino reads process.env; crypto uses Buffer).
      nodePolyfillsFix({ include: ['buffer', 'path', 'process', 'net', 'tty'] }),
      // Isolate the WHOLE app (COOP+COEP on every response) so bb.js threads in-page. Safe because
      // Plaid Hosted Link does not embed a cross-origin iframe (see comment above the plugin).
      crossOriginIsolatePlugin(),
    ],
    resolve: {
      // NOTE: order + regex matters. Vite array aliases match by prefix for string `find`,
      // so a bare '@' would also capture '@aztec/...'. We anchor the '@/' alias with a regex
      // and list the @aztec aliases first.
      alias: [
        ...aztecAliases,
        { find: /^@\//, replacement: path.resolve(__dirname, 'src') + '/' },
      ],
    },
    server: {
      port: 5173,
      // The whole app is served cross-origin-isolated (COOP+COEP) by crossOriginIsolatePlugin()
      // above, so self.crossOriginIsolated === true and bb.js threads in-page. Safe because Plaid
      // Hosted Link opens Plaid's own URL in a popup instead of embedding a cross-origin iframe.
      fs: {
        // The @aztec/* packages are aliased to the local v5 build OUTSIDE this project root, and some
        // (e.g. standard-contracts) dynamically import artifact JSON at runtime. Vite's dev server
        // refuses to serve files outside the workspace unless they're explicitly allowed.
        allow: [path.resolve(__dirname, '..'), AZ],
      },
    },
    optimizeDeps: {
      // These packages load their wasm via `new URL('*.wasm', import.meta.url)`.
      // Pre-bundling them into .vite/deps breaks that relative URL, so the wasm
      // fetch 404s and returns HTML -> "failed to match magic number". Excluding
      // them makes Vite serve them as ESM with the wasm URL intact.
      exclude: ['@aztec/bb.js', '@aztec/noir-acvm_js', '@aztec/noir-noirc_abi', 'zkpassport-bb'],
    },
    define: {
      // bb.js reads these off process.env. Leaving BB_WASM_PATH undefined makes
      // bb.js use its inlined (data-URL) wasm rather than fetching a file —
      // fetching a missing file is what produced the "magic number" error.
      'process.env': JSON.stringify({
        LOG_LEVEL: env.LOG_LEVEL,
        BB_WASM_PATH: env.BB_WASM_PATH,
      }),
    },
  };
});

// PRODUCTION HEADER CAVEAT
// ------------------------
// `vite build` emits static files; it does NOT emit headers. The header logic above only runs under
// `vite dev` / `vite preview`. In production you must set these SITE-WIDE (every path) at your static
// host/CDN so the whole app is cross-origin-isolated and bb.js threads in-page:
//
//     Cross-Origin-Opener-Policy: same-origin
//     Cross-Origin-Embedder-Policy: require-corp
//     Cross-Origin-Resource-Policy: same-origin
//
// This is safe site-wide because Plaid Hosted Link opens Plaid's own URL in a popup rather than
// embedding a cross-origin iframe — there are no cross-origin embeds to break under COEP. (If a
// future cross-origin subresource must load without CORP, switch COEP to `credentialless`.)
//
// If your host can't set isolation headers at all, the app still works: proveCiphertext.ts detects
// crossOriginIsolated===false and proves single-threaded — correct, just slower.
//
// Examples:
//  - Netlify/_headers:    a `/*` block with the three headers above.
//  - Vercel/vercel.json:  a `headers` rule with `source: "/(.*)"`.
//  - nginx:               `add_header` for the three headers in the server/location block.
