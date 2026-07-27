import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { nodePolyfills, type PolyfillOptions } from 'vite-plugin-node-polyfills';
import path from 'node:path';
import fs from 'node:fs';

// The @aztec packages dynamically import contract-artifact JSON via native JSON-module imports
// (`import(url, { with: { type: 'json' } })`). Vite's dev server transforms `.json` into a JS
// module served as text/javascript, which the browser rejects for a `type: 'json'` import
// ("Expected a JSON module script ... MIME type text/javascript"). This pre-middleware serves those
// artifact JSONs (under node_modules/@aztec, root-relative or via /@fs/) as raw application/json so
// the native import succeeds. Scoped to @aztec so app-local JSON imports (static, already handled
// by Vite) are untouched. Dev-only.
const serveAztecArtifactJson = (appRoot: string): Plugin => ({
  name: 'aztec-artifact-json-mime',
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      const url = req.url ?? '';
      // Only override when the browser actually performed a JSON-MODULE import (`with {type:'json'}`):
      // those requests carry `Accept: application/json`. Regular JS-module imports of a `.json` (which
      // Vite transforms to JS) send `Accept: */*` and must fall through to Vite, or they'd fail the
      // opposite MIME check ("expected JS module, got application/json").
      const wantsJson = (req.headers.accept ?? '').includes('application/json');
      if (wantsJson && /\.json(\?|$)/.test(url)) {
        const p = decodeURIComponent(url.split('?')[0]);
        const abs = p.startsWith('/@fs/') ? p.slice('/@fs'.length) : path.join(appRoot, p);
        if (abs.includes('node_modules/@aztec/')) {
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

// The @aztec/* packages resolve straight from npm (5.0.1) via their exports maps — no aliases
// needed. bb.js and the noir wasm packages stay in optimizeDeps.exclude (below) so their
// `import.meta.url` wasm fetch keeps working.
const aztecAliases = [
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
      // Serve the @aztec artifact JSONs as application/json (native JSON-module imports).
      serveAztecArtifactJson(__dirname),
      react(),
      // Aztec SDK assumes Node builtins (pino reads process.env; crypto uses Buffer).
      // util/events/stream are needed by @aztec/foundation's pino logger, which is served
      // un-prebundled since @aztec/kv-store joined optimizeDeps.exclude — without the polyfill
      // alias, bare 'util' resolves to the CJS browserify package, whose named exports
      // (e.g. `inspect`) don't exist when served raw as ESM.
      nodePolyfillsFix({ include: ['buffer', 'path', 'process', 'net', 'tty', 'util', 'events', 'stream'] }),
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
        // Some app data (fixtures, contract artifacts) lives one level up in the repo. Vite's dev
        // server refuses to serve files outside the workspace unless they're explicitly allowed.
        allow: [path.resolve(__dirname, '..')],
      },
    },
    optimizeDeps: {
      // These packages load their wasm via `new URL('*.wasm', import.meta.url)`.
      // Pre-bundling them into .vite/deps breaks that relative URL, so the wasm
      // fetch 404s and returns HTML -> "failed to match magic number". Excluding
      // them makes Vite serve them as ESM with the wasm URL intact.
      //
      // @aztec/kv-store spawns its OPFS SQLite worker the same way
      // (`new Worker(new URL('./worker.js', import.meta.url), {type:'module'})`), and
      // @aztec/sqlite3mc-wasm resolves sqlite3.wasm via `import.meta.url` too. If either is
      // inlined into a .vite/deps chunk (e.g. via @aztec/wallets pre-bundling), the worker URL
      // points at .vite/deps/worker.js which doesn't exist -> the worker dies before its first
      // message -> "SQLite worker crashed: undefined".
      exclude: [
        '@aztec/bb.js',
        '@aztec/noir-acvm_js',
        '@aztec/noir-noirc_abi',
        'zkpassport-bb',
        '@aztec/kv-store',
        '@aztec/sqlite3mc-wasm',
      ],
      // CJS deps imported from the now-un-prebundled @aztec/kv-store / @aztec/foundation source:
      // deps imported only from excluded packages aren't auto-discovered by Vite, so they'd be
      // served as raw CJS ("does not provide an export named ..."). Force-prebundle them for
      // CJS->ESM interop. This list is the COMPLETE set of CJS deps reachable (browser-condition
      // resolution) from the externalized kv-store entrypoints (@aztec/kv-store/sqlite-opfs and
      // /stores, incl. the OPFS worker) — found by walking all ~1.5K files in that module graph.
      //  - pino: @aztec/foundation's logger.
      //  - msgpackr/index-no-eval: kv-store's `#msgpackr` subpath import resolves here in the
      //    browser (kv-store package.json `imports` field); it's dist/index-no-eval.cjs.
      //  - sha3, hash.js: @aztec/foundation/crypto (keccak, sha256).
      //  - eventemitter3: its ESM wrapper default-imports its own CJS index.js.
      include: ['pino', 'msgpackr/index-no-eval', 'sha3', 'hash.js', 'eventemitter3'],
    },
    worker: {
      // kv-store's SQLite worker is an ES module (top-level `import`, `import.meta.url`);
      // Vite's default worker format for `vite build` is iife, which breaks it.
      format: 'es' as const,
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
