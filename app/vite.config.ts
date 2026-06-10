import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { nodePolyfills, type PolyfillOptions } from 'vite-plugin-node-polyfills';
import path from 'node:path';

// Cross-origin isolation for the WHOLE app.
//
// bb.js needs SharedArrayBuffer (=> crossOriginIsolated, i.e. COOP same-origin + COEP) to spin up
// worker threads for faster proving. Bank connection uses Plaid Hosted Link, which opens Plaid's own
// hosted URL in a separate popup/tab rather than embedding a cross-origin iframe, so there are no
// cross-origin embeds — fonts and all assets are same-origin — and the entire top-level document can
// be cross-origin-isolated. That lets proving run IN-PAGE, multi-threaded, with no popup window.
//
// This plugin sets COOP+COEP on every response in `vite dev` and `vite preview`. We use COEP
// `require-corp` (correct since there are no cross-origin embeds); `credentialless` is the fallback if
// a future cross-origin subresource needs to load without CORP. For a static production deploy, set
// the same headers SITE-WIDE at the CDN/server (see note at bottom of this file).
const crossOriginIsolatePlugin = (): Plugin => {
  const apply = (_req: { url?: string }, res: { setHeader(k: string, v: string): void }, next: () => void) => {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    // COEP require-corp gates same-origin subresources unless they carry CORP; mark our own
    // same-origin responses as such so the app's modules/assets/fonts load.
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

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  return {
    plugins: [
      react(),
      // Aztec SDK assumes Node builtins (pino reads process.env; crypto uses Buffer).
      nodePolyfillsFix({ include: ['buffer', 'path', 'process', 'net', 'tty'] }),
      // Isolate the WHOLE app (COOP+COEP on every response) so bb.js threads in-page. Safe because
      // Plaid Hosted Link does not embed a cross-origin iframe (see comment above the plugin).
      crossOriginIsolatePlugin(),
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, 'src'),
      },
    },
    server: {
      port: 5173,
      // The whole app is served cross-origin-isolated (COOP+COEP) by crossOriginIsolatePlugin()
      // above, so self.crossOriginIsolated === true and bb.js threads in-page. Safe because Plaid
      // Hosted Link opens Plaid's own URL in a popup instead of embedding a cross-origin iframe.
    },
    optimizeDeps: {
      // These packages load their wasm via `new URL('*.wasm', import.meta.url)`.
      // Pre-bundling them into .vite/deps breaks that relative URL, so the wasm
      // fetch 404s and returns HTML -> "failed to match magic number". Excluding
      // them makes Vite serve them as ESM with the wasm URL intact.
      exclude: ['@aztec/bb.js', '@aztec/noir-acvm_js', '@aztec/noir-noirc_abi'],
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
