/* Aztec connection config. Browser-safe — reads Vite env (NOT process.env). */

/** Aztec node URL. Override with VITE_AZTEC_NODE_URL; defaults to the local sandbox. */
export const AZTEC_NODE_URL: string =
  import.meta.env.VITE_AZTEC_NODE_URL ?? 'http://localhost:8080';
