import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { nodePolyfills, type PolyfillOptions } from 'vite-plugin-node-polyfills';
import path from 'node:path';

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
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, 'src'),
      },
    },
    server: {
      port: 5173,
      // Cross-origin isolation (COOP/COEP) is DISABLED: a cross-origin-isolated page refuses
      // to embed Plaid Link's cross-origin iframe ("cdn.plaid.com refused to connect"), and
      // even COEP `credentialless` doesn't reliably let Link load. Trade-off: bb.js loses
      // SharedArrayBuffer and proves SINGLE-THREADED (slower).
      //
      // To restore multithreaded proving, re-enable isolation AND move Plaid Link into a
      // separate, non-isolated document (popup or nested same-origin iframe served without
      // COEP) that postMessages the result back — so proving stays isolated, Link doesn't.
      //
      // headers: {
      //   'Cross-Origin-Opener-Policy': 'same-origin',
      //   'Cross-Origin-Embedder-Policy': 'require-corp',
      // },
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
