/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Base URL of the backend that fronts Plaid + the capture relay. */
  readonly VITE_BACKEND_URL?: string;
  /** Aztec node URL (defaults to the local sandbox). */
  readonly VITE_AZTEC_NODE_URL?: string;
}
